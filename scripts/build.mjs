import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bootstrap } from './bootstrap.mjs';

bootstrap();
const root = fileURLToPath(new URL('../', import.meta.url));
mkdirSync(new URL('../dist/', import.meta.url), { recursive: true });
const result = spawnSync('bun', [
  'build', 'src/server.ts', '--target=bun', '--outfile=dist/server.mjs',
], { cwd: root, stdio: 'inherit', shell: false });
if (result.error) {
  console.error('[build] Bun is required on the build runner. The supplied GitHub workflow installs it.');
  throw result.error;
}
if (result.status !== 0) process.exit(result.status ?? 1);
