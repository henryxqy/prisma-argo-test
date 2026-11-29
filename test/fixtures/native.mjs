// Local-only test double. It does not implement or claim a real tunnel/proxy.
import fs from 'node:fs';
import http from 'node:http';
const role = process.argv[2];
const option = name => process.argv[process.argv.indexOf(name) + 1];
if (role.startsWith('xray')) {
  const config = JSON.parse(fs.readFileSync(option('-config'), 'utf8'));
  if (!config.inbounds[0].settings.clients[0].id) process.exit(2);
  if (process.argv.includes('-test')) { console.log('Configuration OK (local test double)'); process.exit(0); }
  if (role === 'xray-idle') { setInterval(() => {}, 1000); }
  else {
  const server = http.createServer((_req, res) => res.end('test-double'));
  server.on('upgrade', (_req, socket, head) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    if (head.length) socket.write(head);
    socket.pipe(socket);
  });
  server.listen(config.inbounds[0].port, '127.0.0.1');
  }
} else {
  const token = option('--token-file');
  if (!fs.readFileSync(token, 'utf8') || (fs.statSync(token).mode & 0o777) !== 0o600) process.exit(3);
  const endpoint = option('--metrics');
  const server = http.createServer((req, res) => { res.writeHead(req.url === '/ready' ? 200 : 404); res.end(); });
  server.listen(Number(endpoint.split(':').pop()), '127.0.0.1');
  if (role === 'tunnel-flaky') setTimeout(() => process.exit(4), 140);
}
