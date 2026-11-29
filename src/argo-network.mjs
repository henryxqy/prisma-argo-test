import http from 'node:http';
import net from 'node:net';
import { fetchLimited, extractXrayZip, runExecutable } from './checks.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PORTS, VERSIONS, wsPath } from './argo-config.mjs';

export async function prepareNative(dir, signal, log, fetchImpl = fetch) {
  if (process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch)) throw Error('Native tunnel requires Linux x64/arm64');
  const cloudArch = process.arch === 'x64' ? 'amd64' : 'arm64';
  const xrayArch = process.arch === 'x64' ? '64' : 'arm64-v8a';
  const write = async (file, bytes) => {
    signal.throwIfAborted();
    if (bytes.length < 4 || bytes.readUInt32BE(0) !== 0x7f454c46) throw Error('Official executable is not ELF');
    await fs.writeFile(file, bytes, { mode: 0o700, flag: 'wx' });
  };
  const xray = path.join(dir, 'xray'), tunnel = path.join(dir, 'cloudflared');
  log(`Downloading pinned cloudflared ${VERSIONS.cloudflared}`);
  {
    const bytes = await fetchLimited(`https://github.com/cloudflare/cloudflared/releases/download/${VERSIONS.cloudflared}/cloudflared-linux-${cloudArch}`, {
      fetchImpl, signal: AbortSignal.any([signal, AbortSignal.timeout(40_000)]),
    });
    await write(tunnel, bytes);
  }
  log(`Downloading pinned Xray ${VERSIONS.xray}`);
  {
    const zip = await fetchLimited(`https://github.com/XTLS/Xray-core/releases/download/v${VERSIONS.xray}/Xray-linux-${xrayArch}.zip`, {
      fetchImpl, signal: AbortSignal.any([signal, AbortSignal.timeout(40_000)]),
    });
    await write(xray, extractXrayZip(zip));
  }
  signal.throwIfAborted();
  log(await runExecutable(tunnel, ['--version']));
  log(await runExecutable(xray, ['version']));
  return { xray: { command: xray, args: [] }, tunnel: { command: tunnel, args: [] } };
}

export function createOrigin({ config, nonce, ports = PORTS }) {
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' };
    if (req.method === 'GET' && req.url === `/__argo_probe/${nonce}`) {
      res.writeHead(200, headers); res.end(`argo-origin:${nonce}`);
    } else if (req.method === 'GET' && ['/', '/healthz'].includes(req.url)) {
      res.writeHead(200, headers); res.end('Prisma Argo origin is listening.\n');
    } else { res.writeHead(404, headers); res.end('Not found\n'); }
  });
  const track = socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  };
  server.on('connection', track);
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== wsPath(config) || req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return;
    }
    socket.pause();
    const upstream = net.createConnection({ host: '127.0.0.1', port: ports.xray });
    track(upstream);
    socket.once('close', () => upstream.destroy());
    upstream.once('close', () => socket.destroy());
    upstream.once('error', () => socket.destroy());
    upstream.setTimeout(10_000, () => upstream.destroy());
    upstream.once('connect', () => {
      upstream.setTimeout(0);
      // Rebuild the received upgrade without injecting configuration or secrets.
      let initial = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
      for (let i = 0; i < req.rawHeaders.length; i += 2) initial += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
      upstream.write(`${initial}\r\n`);
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket); socket.resume();
    });
  });
  return {
    listen: () => new Promise((resolve, reject) => { server.once('error', reject); server.listen(ports.origin, '127.0.0.1', resolve); }),
    async close() {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections?.();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    },
  };
}

export async function edgeReady(ports = PORTS, signal, fetchImpl = fetch) {
  const response = await fetchImpl(`http://127.0.0.1:${ports.metrics}/ready`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]), redirect: 'error',
  });
  await response.body?.cancel();
  return response.status === 200;
}

export async function verifyHostname(config, nonce, signal, fetchImpl = fetch) {
  const response = await fetchImpl(`https://${config.argoDomain}/__argo_probe/${nonce}`, {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  if (response.status !== 200) { await response.body?.cancel(); throw Error(`Fixed hostname returned HTTP ${response.status}`); }
  const reader = response.body.getReader();
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += Buffer.from(chunk.value).toString();
      if (text.length > 256) throw Error('Fixed hostname did not return this instance proof');
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  if (text !== `argo-origin:${nonce}`) throw Error('Fixed hostname points to another origin or connector');
  return true;
}

export function vlessRequest(uuid) {
  const host = Buffer.from('example.com');
  const port = Buffer.alloc(2); port.writeUInt16BE(80);
  return Buffer.concat([
    Buffer.from([0]), Buffer.from(uuid.replaceAll('-', ''), 'hex'),
    Buffer.from([0, 1]), port, Buffer.from([2, host.length]), host,
    Buffer.from('GET / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n'),
  ]);
}

// Public WSS -> Cloudflare -> local upgrade router -> Xray -> example.com:80.
// This is independent of the process /ready check and proves actual forwarding.
export function verifyForwarding(config, signal, { WebSocketImpl = globalThis.WebSocket, timeoutMs = 12_000 } = {}) {
  return new Promise((resolve, reject) => {
    let ws, timer, settled = false, received = Buffer.alloc(0);
    const finish = error => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal.removeEventListener('abort', aborted);
      try { ws?.close(); } catch {}
      error ? reject(error) : resolve(true);
    };
    const aborted = () => finish(Error('Forwarding check canceled'));
    if (signal.aborted) { reject(Error('Forwarding check canceled')); return; }
    signal.addEventListener('abort', aborted, { once: true });
    timer = setTimeout(() => finish(Error('VLESS forwarding test timed out (example.com:80)')), timeoutMs);
    try {
      ws = new WebSocketImpl(`wss://${config.argoDomain}${wsPath(config)}`);
      ws.binaryType = 'arraybuffer';
      ws.addEventListener('open', () => {
        if (settled) { try { ws.close(); } catch {} return; }
        ws.send(vlessRequest(config.uuid));
      });
      ws.addEventListener('error', () => finish(Error('Public WSS connection failed')));
      ws.addEventListener('close', () => finish(Error('Public WSS closed before a proxy response')));
      ws.addEventListener('message', event => {
        if (settled) return;
        if (!(event.data instanceof ArrayBuffer) && !ArrayBuffer.isView(event.data)) { finish(Error('Expected a binary VLESS response')); return; }
        received = Buffer.concat([received, Buffer.from(event.data)]);
        if (received.length > 32_768) { finish(Error('Forwarding response exceeded the check limit')); return; }
        if (received.length < 2) return;
        if (received[0] !== 0) { finish(Error('Invalid VLESS response version')); return; }
        const offset = 2 + received[1];
        if (received.length <= offset) return;
        const body = received.subarray(offset).toString('latin1');
        if (!body.includes('\r\n\r\n')) return;
        if (!/^HTTP\/1\.[01] [23]\d\d\b/.test(body)) { finish(Error('Proxy target returned an unexpected HTTP response')); return; }
        finish();
      });
    } catch (error) { finish(error); }
  });
}
