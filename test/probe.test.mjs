import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { createProbeHandler } from '../src/web.mjs';
import { crc32, extractXrayZip, fetchLimited, loopbackCheck, runExecutable } from '../src/checks.mjs';

test('HTTP health stays available and no tunnel is claimed before checks', async () => {
  const handler = createProbeHandler({ log() {} });
  assert.equal(await (await handler(new Request('https://probe.test/healthz'))).text(), 'alive\n');
  const report = await (await handler(new Request('https://probe.test/api/status'))).json();
  assert.equal(report.state, 'idle');
  assert.equal(report.tunnelStarted, false);
  const page = await (await handler(new Request('https://probe.test/'))).text();
  assert.match(page, /不会启动隧道/);
});

test('Only one bounded job runs per instance; progress and held promise are available', async () => {
  let calls = 0, held;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const handler = createProbeHandler({
    log() {}, hold(work) { held = work; },
    run: async ({ onResult }) => {
      calls++;
      const item = { id: 'mock', label: 'mock', status: 'pass', detail: 'ok' };
      onResult(item);
      await gate;
      return { results: [item], verdict: 'preflight-passed', tunnelStarted: false };
    },
  });
  const start = () => handler(new Request('https://probe.test/api/run', { method: 'POST', headers: { 'X-Probe-Run': '1' } }));
  assert.equal((await start()).status, 202);
  assert.equal((await start()).status, 200);
  assert.equal(calls, 1);
  assert.ok(held instanceof Promise);
  release(); await held;
  const report = await (await handler(new Request('https://probe.test/report.json'))).json();
  assert.equal(report.state, 'finished');
  assert.equal(report.tunnelStarted, false);
  assert.equal(report.endToEndVerified, false);
  assert.equal((await start()).status, 200);
  assert.equal(calls, 1);
});

test('A failed check job does not bring down HTTP and is not marked as passed', async () => {
  let held;
  const handler = createProbeHandler({ log() {}, hold(work) { held = work; }, run: async () => { throw new Error('spawn denied'); } });
  const request = new Request('https://probe.test/api/run', { method: 'POST', headers: { 'X-Probe-Run': '1' } });
  await handler(request); await held;
  const result = await (await handler(new Request('https://probe.test/api/status'))).json();
  assert.equal(result.state, 'error');
  assert.match(result.error, /spawn denied/);
  assert.equal((await handler(new Request('https://probe.test/healthz'))).status, 200);
});

test('Cross-site form POST without the diagnostic header cannot start downloads', async () => {
  let called = false;
  const handler = createProbeHandler({ run: async () => { called = true; } });
  const response = await handler(new Request('https://probe.test/api/run', { method: 'POST' }));
  assert.equal(response.status, 403);
  assert.equal(called, false);
});

test('A real child version command works and a hung child is killed', async () => {
  assert.match(await runExecutable(process.execPath, ['--version']), /^v\d/);
  await assert.rejects(runExecutable(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], 100), /timed out/);
});

test('Loopback HTTP listeners work in the local verification environment', async () => {
  assert.match(await loopbackCheck(), /Local HTTP/);
});

test('Official-download helper refuses HTTP errors and oversized streamed bodies', async () => {
  await assert.rejects(fetchLimited('https://example.invalid', { fetchImpl: async () => new Response('no', { status: 403 }) }), /HTTP 403/);
  await assert.rejects(fetchLimited('https://example.invalid', { limit: 3, fetchImpl: async () => new Response('1234') }), /size limit/);
  const file = await fetchLimited('https://example.invalid', { limit: 4, fetchImpl: async () => new Response('1234') });
  assert.equal(file.toString(), '1234');
});

function fixtureZip(name = 'xray', body = Buffer.from('version-fixture'), method = 8) {
  const filename = Buffer.from(name);
  const packed = method === 8 ? deflateRawSync(body) : body;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
  local.writeUInt32LE(crc32(body), 14); local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(body.length, 22); local.writeUInt16LE(filename.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(method, 10);
  central.writeUInt32LE(crc32(body), 16); central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(body.length, 24); central.writeUInt16LE(filename.length, 28);
  const record = Buffer.concat([local, filename, packed]);
  const directory = Buffer.concat([central, filename]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(record.length, 16);
  return Buffer.concat([record, directory, end]);
}

test('Only the top-level xray ZIP entry is extracted, with CRC validation', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  for (const method of [0, 8]) assert.equal(extractXrayZip(fixtureZip('xray', Buffer.from('fixture'), method)).toString(), 'fixture');
  assert.throws(() => extractXrayZip(fixtureZip('../xray')), /not found/);
  assert.throws(() => extractXrayZip(Buffer.from('not a zip')), /end record/);
  const bad = fixtureZip('xray', Buffer.from('fixture'), 0);
  bad[34] ^= 1;
  assert.throws(() => extractXrayZip(bad), /checksum mismatch/);
});
