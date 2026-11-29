import { spawn } from 'node:child_process';
import { promises as dns } from 'node:dns';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

const MAX_DOWNLOAD = 96 * 1024 * 1024;
const MAX_NATIVE = 192 * 1024 * 1024;
export const EDGE_HOSTS = ['region1.v2.argotunnel.com', 'region2.v2.argotunnel.com'];

function detail(error) {
  return `${error?.code ? `${error.code}: ` : ''}${error?.message || String(error)}`.slice(0, 500);
}

export async function timed(work, milliseconds, label = 'timeout') {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label)), milliseconds); }),
    ]);
  } finally { clearTimeout(timer); }
}

export function runExecutable(file, args, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    let child, timer, settled = false, output = '';
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(output.trim());
    };
    try {
      child = spawn(file, args, {
        shell: false, stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'C' },
      });
    } catch (error) { finish(error); return; }
    const collect = (chunk) => {
      output += chunk.toString();
      if (output.length > 8192) {
        child.kill('SIGKILL');
        finish(new Error('Child output exceeded the 8 KiB limit'));
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('error', finish);
    child.once('close', (code, signal) => finish(
      code === 0 ? null : new Error(`Process exited: code=${code}, signal=${signal}; ${output.slice(0, 700)}`),
    ));
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error('Native process timed out and was killed'));
    }, timeoutMs);
  });
}

export function tcpCheck(host, port, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let socket, settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket?.destroy();
      if (error) reject(error); else resolve(`TCP ${port} connected`);
    };
    const timer = setTimeout(() => finish(new Error(`TCP ${port} timed out`)), timeoutMs);
    try {
      socket = net.createConnection({ host, port });
      socket.once('connect', () => finish());
      socket.once('error', finish);
    } catch (error) { finish(error); }
  });
}

export async function loopbackCheck() {
  const server = http.createServer((_req, res) => res.end('loopback-ok'));
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;
    const text = await new Promise((resolve, reject) => {
      const request = http.get(`http://127.0.0.1:${port}/`, { agent: false }, response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', data => { body += data; });
        response.once('end', () => resolve(body));
        response.once('error', reject);
      });
      request.setTimeout(3000, () => request.destroy(new Error('Loopback HTTP timed out')));
      request.once('error', reject);
    });
    if (text !== 'loopback-ok') throw new Error('Unexpected loopback response');
    return 'Local HTTP listener and loopback requests work';
  } finally {
    server.closeAllConnections?.();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}

export async function fetchLimited(url, { fetchImpl = fetch, limit = MAX_DOWNLOAD, signal } = {}) {
  const response = await fetchImpl(url, {
    redirect: 'follow', signal,
    headers: { 'User-Agent': 'prisma-argo-compatibility-probe/1.0' },
  });
  if (!response.ok) throw new Error(`Official download returned HTTP ${response.status}`);
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('Download exceeds the size limit');
  }
  if (!response.body) throw new Error('Download has no response body');
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw new Error('Download exceeds the size limit');
      chunks.push(Buffer.from(value));
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
  if (!total) throw new Error('Downloaded file is empty');
  return Buffer.concat(chunks, total);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, i) => {
  let n = i;
  for (let b = 0; b < 8; b++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export function crc32(buffer) {
  let n = 0xffffffff;
  for (const byte of buffer) n = CRC_TABLE[(n ^ byte) & 255] ^ (n >>> 8);
  return (n ^ 0xffffffff) >>> 0;
}

// Extract exactly the official top-level xray entry. Never extract archive
// paths or execute a shell/unzip command. ZIP64 and encrypted ZIPs are refused.
export function extractXrayZip(buffer) {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50 && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) {
      end = i; break;
    }
  }
  if (end < 0) throw new Error('ZIP end record missing');
  const count = buffer.readUInt16LE(end + 10);
  let cursor = buffer.readUInt32LE(end + 16);
  if (count === 65535 || cursor === 0xffffffff || buffer.readUInt16LE(end + 4) !== 0) throw new Error('Unsupported ZIP64 or multi-disk archive');
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Invalid ZIP directory');
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const packed = buffer.readUInt32LE(cursor + 20);
    const size = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const offset = buffer.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > end) throw new Error('Truncated ZIP directory');
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    cursor = next;
    if (name !== 'xray') continue;
    if (flags & 1 || ![0, 8].includes(method) || size > MAX_NATIVE || packed > MAX_DOWNLOAD || offset + 30 > end) throw new Error('Unsupported or oversized xray ZIP entry');
    if (buffer.readUInt32LE(offset) !== 0x04034b50 || buffer.readUInt16LE(offset + 8) !== method) throw new Error('Invalid ZIP local header');
    const start = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
    if (start + packed > end) throw new Error('Truncated xray data');
    const compressed = buffer.subarray(start, start + packed);
    const result = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: MAX_NATIVE });
    if (result.length !== size || crc32(result) !== expectedCrc) throw new Error('Xray ZIP size or checksum mismatch');
    return result;
  }
  throw new Error('Official xray executable was not found in the ZIP');
}

function assertElf(buffer) {
  if (buffer.length < 4 || buffer.readUInt32BE(0) !== 0x7f454c46) throw new Error('Downloaded executable is not a Linux ELF binary');
}

export async function runChecks({ onResult = () => {}, fetchImpl = fetch } = {}) {
  const results = [];
  let directory;
  const run = async (id, label, work) => {
    const start = Date.now();
    let item;
    try { item = { id, label, status: 'pass', detail: String(await work()).slice(0, 800) }; }
    catch (error) { item = { id, label, status: 'fail', detail: detail(error) }; }
    item.durationMs = Date.now() - start;
    results.push(item);
    onResult(item);
    return item.status === 'pass';
  };
  const writable = await run('filesystem', '临时目录写入', async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'prisma-argo-probe-'));
    await fs.writeFile(path.join(directory, 'check.txt'), 'probe');
    return 'Temporary files can be created';
  });
  const spawnWorks = await run('child-process', '启动子进程', () => runExecutable(process.execPath, ['--version']));
  await run('loopback', '本机端口监听', loopbackCheck);
  for (const [i, host] of EDGE_HOSTS.entries()) {
    await run(`dns-${i + 1}`, `Cloudflare DNS ${i + 1}`, async () => {
      const addresses = await timed(() => dns.lookup(host, { all: true }), 4000, 'DNS lookup timed out');
      if (!addresses.length) throw new Error('DNS returned no addresses');
      return `${host}: ${addresses.length} address(es)`;
    });
    await run(`tcp-${i + 1}`, `Cloudflare TCP 7844 · ${i + 1}`, () => tcpCheck(host, 7844));
  }
  try {
    if (writable && spawnWorks && process.platform === 'linux' && ['x64', 'arm64'].includes(process.arch)) {
      const cloudArch = process.arch === 'x64' ? 'amd64' : 'arm64';
      await run('cloudflared', '执行官方 cloudflared', async () => {
        const bytes = await fetchLimited(`https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${cloudArch}`, {
          fetchImpl, signal: AbortSignal.timeout(35000),
        });
        assertElf(bytes);
        const filename = path.join(directory, 'cloudflared');
        await fs.writeFile(filename, bytes, { mode: 0o700 });
        return runExecutable(filename, ['--version']);
      });
      const xrayArch = process.arch === 'x64' ? '64' : 'arm64-v8a';
      await run('xray', '执行官方 Xray', async () => {
        const zip = await fetchLimited(`https://github.com/XTLS/Xray-core/releases/latest/download/Xray-linux-${xrayArch}.zip`, {
          fetchImpl, signal: AbortSignal.timeout(35000),
        });
        const bytes = extractXrayZip(zip);
        assertElf(bytes);
        const filename = path.join(directory, 'xray');
        await fs.writeFile(filename, bytes, { mode: 0o700 });
        return runExecutable(filename, ['version']);
      });
    } else {
      for (const [id, label] of [['cloudflared', '执行官方 cloudflared'], ['xray', '执行官方 Xray']]) {
        const item = { id, label, status: 'skipped', detail: 'Requires writable temp storage, child processes, and Linux x64/arm64', durationMs: 0 };
        results.push(item); onResult(item);
      }
    }
  } finally {
    if (directory) await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
  }
  return {
    results,
    verdict: results.every(item => item.status === 'pass') ? 'preflight-passed' : 'preflight-incomplete',
    tunnelStarted: false,
    tunnelAuthenticated: false,
    endToEndVerified: false,
    note: 'Only compatibility preflight was performed. TCP reachability does not prove a Cloudflare tunnel handshake, authentication, proxy traffic, or continuity across idle suspension.',
  };
}
