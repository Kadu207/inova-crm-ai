import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [
  path.join(backend, 'node_modules/.bin/prisma'),
  path.join(backend, '../node_modules/.bin/prisma'),
];
const prismaBin = candidates.find((candidate) => existsSync(candidate));
if (!prismaBin) {
  console.error('Prisma CLI local não encontrado; rode npm ci antes de gerar o client.');
  process.exit(1);
}

const result = spawnSync(prismaBin, ['generate'], {
  cwd: backend,
  stdio: 'inherit',
  env: {
    ...process.env,
    // Generate does not connect. A dummy URL keeps CI/postinstall independent
    // from real secrets; migrate/runtime still require the real DATABASE_URL.
    DATABASE_URL:
      process.env.DATABASE_URL ||
      'postgresql://generate:generate@localhost:5432/generate?schema=public',
  },
});
process.exit(result.status ?? 1);
