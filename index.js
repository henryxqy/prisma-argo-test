// Local preview only. Prisma deployment starts the bundled src/server.ts.
import http from 'node:http';
import { ArgoRuntime } from './src/argo-runtime.mjs';
import { createArgoHandler } from './src/argo-web.mjs';

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
const runtime = new ArgoRuntime({
  argoAuth: process.env.ARGO_AUTH, argoDomain: process.env.ARGO_DOMAIN,
  uuid: process.env.UUID, adminKey: process.env.ADMIN_KEY,
});
const handler = createArgoHandler(runtime);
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
    res.end('Argo HTTP error');
  }
}).listen(port, '0.0.0.0', () => console.log(`[argo] Local preview: http://localhost:${port}`));
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { void runtime.stop().finally(() => process.exit(0)); });
