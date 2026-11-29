import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// The Prisma build tools are declared with exact versions in package.json and
// installed with npm ci/install. This only repairs a tree that is missing one
// of them; it never re-resolves versions, so the pins in package.json hold.
const packages = ['@prisma/composer', '@prisma/composer-prisma-cloud', '@prisma/compute', 'prisma'];

export function bootstrap() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const missing = packages.some(name => !existsSync(path.join(root, 'node_modules', name, 'package.json')));
  if (!missing) return;
  console.log('[build] Installing the Prisma build tools declared in package.json.');
  const result = spawnSync('npm', ['install', '--no-audit', '--no-fund'], {
    cwd: root, stdio: 'inherit', shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Prisma tool installation failed (${result.status}). See the preceding npm error.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) bootstrap();
