import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PORTS, SESSION_MS, readArgoConfig, redact, xrayConfig } from './argo-config.mjs';
import { createOrigin, edgeReady, prepareNative, verifyForwarding, verifyHostname } from './argo-network.mjs';
import { runExecutable, tcpCheck } from './checks.mjs';

function pause(ms, signal) {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(); return; }
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

async function terminate(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; clearTimeout(force); clearTimeout(last); resolve(); } };
    child.once('close', done);
    const force = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1800);
    const last = setTimeout(done, 3500);
    try { child.kill('SIGTERM'); } catch { done(); }
    if (child.exitCode !== null || child.signalCode !== null) done();
  });
}

export class ArgoRuntime {
  constructor(values, options = {}) {
    this.loaded = readArgoConfig(values);
    this.config = this.loaded.config;
    this.ports = options.ports || PORTS;
    this.policy = { sessionMs: SESSION_MS, tickMs: 5000, restartBaseMs: 2000, disconnectedMs: 60_000, verifyEveryMs: 30_000, ...options.policy };
    this.prepare = options.prepare || prepareNative;
    this.checkEdge = options.checkEdge || edgeReady;
    this.checkHostname = options.checkHostname || verifyHostname;
    this.checkForwarding = options.checkForwarding || verifyForwarding;
    this.writeLog = options.log || console.log;
    this.instance = randomUUID(); this.work = null; this.records = {}; this.logs = [];
    this.state = { phase: 'idle', startedAt: null, deadlineAt: null, finishedAt: null, xrayListening: false, edgeConnected: false, hostnameVerified: false, endToEndVerified: false, lastCheckedAt: null, error: null, restarts: { xray: 0, tunnel: 0 } };
  }

  log(message) {
    const text = redact(message, this.config || {}, [this.nonce]);
    const item = { time: new Date().toISOString(), text };
    this.logs.push(item); if (this.logs.length > 100) this.logs.shift();
    this.writeLog(`[argo] ${text}`);
  }

  status(includeLogs = false) {
    const now = Date.now();
    const expired = this.work && now >= this.state.deadlineAt;
    if (expired && !this.controller.signal.aborted) this.requestStop('expired');
    const remaining = this.work ? Math.max(0, Math.ceil((this.state.deadlineAt - now) / 1000)) : 0;
    const ready = !!this.work && !this.controller.signal.aborted && !!remaining &&
      this.state.xrayListening && this.state.edgeConnected && this.state.hostnameVerified && this.state.endToEndVerified;
    return {
      instance: this.instance, configured: !!this.config, missing: this.loaded.missing,
      configurationError: this.loaded.error, domain: this.config?.argoDomain || null,
      ...this.state, phase: expired ? 'expired' : this.state.phase,
      active: !!this.work, remainingSeconds: remaining, ready,
      publicOrigin: 'http://127.0.0.1:8001',
      note: '15-minute trial; readiness requires a real forwarding check. This does not guarantee long-term availability.',
      ...(includeLogs ? { logs: [...this.logs] } : {}),
    };
  }

  start() {
    if (this.work) return this.work;
    if (!this.config) throw Error(this.loaded.error);
    this.controller = new AbortController(); this.stopReason = null; this.logs = [];
    this.nonce = randomBytes(24).toString('hex'); this.records = {};
    const now = Date.now();
    Object.assign(this.state, { phase: 'starting', startedAt: new Date(now).toISOString(), deadlineAt: now + this.policy.sessionMs, finishedAt: null, xrayListening: false, edgeConnected: false, hostnameVerified: false, endToEndVerified: false, lastCheckedAt: null, error: null, restarts: { xray: 0, tunnel: 0 } });
    this.deadlineTimer = setTimeout(() => this.requestStop('expired'), this.policy.sessionMs);
    this.work = this.run().catch(error => {
      if (!this.stopReason) {
        this.state.phase = 'failed'; this.state.error = redact(error?.message || error, this.config, [this.nonce]);
        this.log(`Session failed: ${this.state.error}`);
      }
    }).finally(async () => {
      this.controller.abort(); clearTimeout(this.deadlineTimer);
      await Promise.all(Object.values(this.records).map(record => terminate(record.child)));
      await this.origin?.close().catch(error => this.log(`Origin cleanup: ${error.message}`));
      this.origin = null;
      if (this.dir) await fs.rm(this.dir, { recursive: true, force: true }).catch(error => this.log(`Temporary cleanup: ${error.message}`));
      this.dir = null;
      this.state.xrayListening = false; this.state.edgeConnected = false;
      this.state.hostnameVerified = false; this.state.endToEndVerified = false;
      this.state.phase = this.stopReason || 'failed'; this.state.finishedAt = new Date().toISOString();
      this.work = null;
      this.log(`Session ended: ${this.state.phase}; child processes stopped`);
    });
    return this.work;
  }

  requestStop(reason = 'stopped') {
    if (!this.work || this.stopReason) return;
    this.stopReason = reason; this.state.phase = 'stopping';
    this.controller.abort();
    for (const record of Object.values(this.records)) { try { record.child?.kill('SIGTERM'); } catch {} }
  }

  async stop() { this.requestStop(); await this.work; }

  assertActive() {
    if (Date.now() >= this.state.deadlineAt) this.requestStop('expired');
    this.controller.signal.throwIfAborted();
  }

  launch(name) {
    this.assertActive();
    const previous = this.records[name];
    if (previous?.child) return;
    const command = this.commands[name];
    const record = previous || { child: null, attempts: 0, nextAttempt: 0 };
    if (previous) {
      if (record.attempts >= 3) throw Error(`${name} exceeded the 3-restart session limit`);
      record.attempts++; this.state.restarts[name] = record.attempts;
    }
    this.records[name] = record;
    this.log(`Starting ${name}${record.attempts ? ` (restart ${record.attempts}/3)` : ''}; shell=false`);
    let child;
    try {
      child = spawn(command.command, [...command.args, ...this.args[name]], {
        shell: false, stdio: ['ignore', 'pipe', 'pipe'], cwd: this.dir,
        env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: this.dir, LANG: 'C' },
      });
    } catch (error) { this.log(`${name} spawn: ${error.message}`); record.nextAttempt = Date.now() + this.policy.restartBaseMs; return; }
    record.child = child;
    for (const stream of [child.stdout, child.stderr]) {
      let pending = '';
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        pending += chunk;
        const lines = pending.split(/\r?\n/); pending = lines.pop().slice(-4096);
        for (const line of lines.slice(-40)) if (line) this.log(`${name}: ${line}`);
      });
    }
    child.once('error', error => this.log(`${name} process error: ${error.message}`));
    child.once('close', (code, signal) => {
      if (record.child !== child) return;
      record.child = null;
      if (name === 'xray') this.state.xrayListening = false;
      else this.state.edgeConnected = false;
      this.state.hostnameVerified = false; this.state.endToEndVerified = false;
      this.state.phase = this.stopReason ? 'stopping' : 'reconnecting';
      record.nextAttempt = Date.now() + this.policy.restartBaseMs * 2 ** record.attempts;
      if (!this.stopReason) this.log(`${name} exited: code=${code}, signal=${signal}; restart scheduled`);
    });
  }

  async run() {
    this.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prisma-argo-session-'));
    await fs.chmod(this.dir, 0o700);
    this.assertActive();
    const configFile = path.join(this.dir, 'xray.json'), tokenFile = path.join(this.dir, 'tunnel-token');
    await fs.writeFile(configFile, JSON.stringify(xrayConfig(this.config, this.ports.xray)), { mode: 0o600 });
    await fs.writeFile(tokenFile, this.config.argoAuth, { mode: 0o600 });
    this.commands = await this.prepare(this.dir, this.controller.signal, text => this.log(text));
    this.assertActive();
    const command = this.commands.xray;
    this.log(await runExecutable(command.command, [...command.args, 'run', '-test', '-config', configFile]));
    this.assertActive();
    this.origin = createOrigin({ config: this.config, nonce: this.nonce, ports: this.ports });
    await this.origin.listen();
    this.args = {
      xray: ['run', '-config', configFile],
      tunnel: ['tunnel', '--edge-ip-version', 'auto', '--no-autoupdate', '--protocol', 'http2', '--metrics', `127.0.0.1:${this.ports.metrics}`, 'run', '--token-file', tokenFile],
    };
    this.launch('xray'); this.launch('tunnel');
    this.log(`Fixed tunnel origin must be http://127.0.0.1:${this.ports.origin}; session has a fixed deadline`);
    let disconnectedSince = Date.now(), xrayUnhealthySince = Date.now(), lastVerify = 0;
    while (!this.controller.signal.aborted) {
      this.assertActive();
      for (const name of ['xray', 'tunnel']) {
        if (!this.records[name].child && Date.now() >= this.records[name].nextAttempt) this.launch(name);
      }
      this.state.xrayListening = !!this.records.xray.child && await tcpCheck('127.0.0.1', this.ports.xray, 1000).then(() => true, () => false);
      this.state.edgeConnected = !!this.records.tunnel.child && await this.checkEdge(this.ports, this.controller.signal).catch(() => false);
      this.assertActive();
      this.state.lastCheckedAt = new Date().toISOString();
      if (this.state.xrayListening) xrayUnhealthySince = Date.now();
      else if (this.records.xray.child && Date.now() - xrayUnhealthySince > this.policy.disconnectedMs) {
        this.log('Xray listener remained unhealthy; restarting Xray');
        await terminate(this.records.xray.child); xrayUnhealthySince = Date.now();
      }
      if (this.state.edgeConnected) disconnectedSince = Date.now();
      else if (this.records.tunnel.child && Date.now() - disconnectedSince > this.policy.disconnectedMs) {
        this.log('Cloudflare /ready remained unhealthy; restarting cloudflared');
        await terminate(this.records.tunnel.child); disconnectedSince = Date.now();
      }
      if (!this.state.xrayListening || !this.state.edgeConnected) {
        this.state.hostnameVerified = false; this.state.endToEndVerified = false;
        this.state.phase = 'reconnecting'; lastVerify = 0;
      } else if (Date.now() - lastVerify >= this.policy.verifyEveryMs) {
        lastVerify = Date.now(); this.state.phase = 'verifying';
        this.state.hostnameVerified = false; this.state.endToEndVerified = false;
        try {
          await this.checkHostname(this.config, this.nonce, this.controller.signal);
          this.state.hostnameVerified = true;
          await this.checkForwarding(this.config, this.controller.signal);
          this.assertActive();
          this.state.endToEndVerified = true; this.state.phase = 'ready'; this.state.error = null;
          this.log('READY: native listener, Cloudflare /ready, hostname origin proof and VLESS forwarding passed');
        } catch (error) {
          if (this.controller.signal.aborted) break;
          this.state.error = redact(error?.message || error, this.config, [this.nonce]);
          this.state.phase = 'verification-failed'; this.log(`Connection check: ${this.state.error}`);
        }
      }
      await pause(this.policy.tickMs, this.controller.signal);
    }
  }
}
