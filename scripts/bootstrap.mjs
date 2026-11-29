import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The application shell and tests have zero external dependencies. The real
// Prisma build tools are installed on the build runner, never in the app VM.
// Save the resolved tools and lockfile there so the official deploy action
// can discover the project's own Prisma CLI and run npm ci consistently.
const require = createRequire(import.meta.url);
const packages = ['@prisma/composer', '@prisma/composer-prisma-cloud', '@prisma/compute', 'prisma'];
const entryPoints = ['@prisma/composer/config', '@prisma/composer-prisma-cloud', '@prisma/compute', 'prisma/config'];

export function bootstrap() {
  const missing = entryPoints.some(specifier => {
    try { require.resolve(specifier); return false; } catch { return true; }
  });
  if (!missing) return;
  console.log('[build] Installing the official Prisma build tools from npm.');
  const result = spawnSync('npm', [
    'install', '--save-dev', '--save-exact', '--no-audit', '--no-fund',
    ...packages.map(name => `${name}@latest`),
  ], { cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Prisma tool installation failed (${result.status}). See the preceding npm error.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) bootstrap();
