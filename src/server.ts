import { waitUntil } from '@prisma/compute';
import service from './service.ts';
import { createProbeHandler } from './web.mjs';

const handler = createProbeHandler({
  hold: (work: Promise<unknown>) => waitUntil(work, { signal: AbortSignal.timeout(135_000) }),
});

Bun.serve({ port: service.port(), hostname: '0.0.0.0', fetch: handler });
console.log('[probe] HTTP ready. No tunnel started. Open the page to run a bounded check.');
export default handler;
