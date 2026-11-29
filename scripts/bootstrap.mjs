import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The application shell and tests have zero external dependencies. The Prisma
// build tools are declared in package.json and installed with npm ci; this
// only installs them from the manifest when they are genuinely absent, and
// never edits the manifest itself (require.resolve cannot see ESM-only
// packages such as @prisma/compute and prisma/config).
const packages = ['@prisma/composer', '@prisma/composer-prisma-cloud', '@prisma/compute', 'prisma'];

export function bootstrap() {
  const missing = packages.some(name => !existsSync(
    fileURLToPath(new URL(`../node_modules/${name}/package.json`, import.meta.url)),
  ));
  if (!missing) return;
  console.log('[build] Installing the declared Prisma build tools from the manifest.');
  const result = spawnSync('npm', ['install', '--no-audit', '--no-fund'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: 'inherit', shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Prisma tool installation failed (${result.status}). See the preceding npm error.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) bootstrap();
