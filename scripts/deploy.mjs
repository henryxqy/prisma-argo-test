import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bootstrap } from './bootstrap.mjs';

bootstrap();
const cli = fileURLToPath(new URL('../node_modules/.bin/prisma', import.meta.url));
const result = spawnSync(cli, ['deploy', ...process.argv.slice(2)], {
  cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: 'inherit', shell: false,
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
