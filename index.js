// Local preview only. Prisma deployment starts the bundled src/server.ts.
import http from 'node:http';
import { createProbeHandler } from './src/web.mjs';

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
const handler = createProbeHandler();
http.createServer(async (req, res) => {
  req.resume();
  try {
    const request = new Request(`http://${req.headers.host || 'localhost'}${req.url}`, {
      method: req.method,
      headers: req.headers,
    });
    const response = await handler(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Probe HTTP error');
  }
}).listen(port, '0.0.0.0', () => console.log(`[probe] Local preview: http://localhost:${port}`));
