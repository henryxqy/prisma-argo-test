import { waitUntil } from '@prisma/compute';
import service from './service.ts';
import { ArgoRuntime } from './argo-runtime.mjs';
import { createArgoHandler } from './argo-web.mjs';

const input = service.input();
const runtime = new ArgoRuntime({
  argoAuth: input.argoAuth?.expose(),
  argoDomain: input.argoDomain,
  uuid: input.uuid?.expose(),
  adminKey: input.adminKey?.expose(),
});
const handler = createArgoHandler(runtime, {
  hold: (work: Promise<unknown>, milliseconds: number) => waitUntil(work, { signal: AbortSignal.timeout(milliseconds) }),
});

Bun.serve({ port: service.port(), hostname: '0.0.0.0', fetch: handler });
console.log('[argo] HTTP ready. Open the page to start a fixed 15-minute tunnel trial.');
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => { void runtime.stop().finally(() => process.exit(0)); });
}
export default handler;
