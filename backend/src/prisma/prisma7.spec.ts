import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '../../..');
const backend = join(root, 'backend');

function read(path: string): string {
  return readFileSync(join(root, path), 'utf8');
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

describe('Prisma 7 contract', () => {
  it('pins Prisma 7.10.1 and keeps CLI in production dependencies', () => {
    const pkg = JSON.parse(read('backend/package.json'));
    expect(pkg.dependencies['@prisma/client']).toBe('7.10.1');
    expect(pkg.dependencies['@prisma/adapter-pg']).toBe('7.10.1');
    expect(pkg.dependencies.prisma).toBe('7.10.1');
    expect(pkg.dependencies.pg).toBe('8.23.1');
    expect(pkg.dependencies.dotenv).toBe('18.0.10');
    expect(pkg.prisma).toBeUndefined();
  });

  it('uses prisma-client, explicit output, config datasource and adapter', () => {
    const schema = read('backend/prisma/schema.prisma');
    expect(schema).toMatch(/provider\s+=\s+"prisma-client"/);
    expect(schema).toMatch(/output\s+=\s+"\.\.\/src\/generated\/prisma"/);
    expect(schema).toMatch(/moduleFormat\s+=\s+"cjs"/);
    expect(schema).not.toMatch(/^\s*url\s*=/m);
    const config = read('backend/prisma.config.ts');
    expect(config).toContain('defineConfig');
    expect(config).toContain("env('DATABASE_URL')");
    expect(read('backend/src/prisma/prisma.service.ts')).toContain('createPrismaClient');
    expect(read('backend/src/prisma/prisma-client.factory.ts')).toContain('PrismaPg');
  });

  it('has no application imports from @prisma/client and no unused worker Prisma deps', () => {
    const files = [...walk(join(backend, 'src')), join(backend, 'prisma/seed.ts')].filter(
      (path) =>
        path.endsWith('.ts') && !path.includes('/generated/') && !path.endsWith('prisma7.spec.ts'),
    );
    for (const file of files) {
      expect(readFileSync(file, 'utf8')).not.toContain("from '@" + "prisma/client'");
    }
    const workers = JSON.parse(read('workers/package.json'));
    expect(workers.dependencies['@prisma/client']).toBeUndefined();
    expect(workers.devDependencies.prisma).toBeUndefined();
  });

  it('quality gate uses the local pinned CLI, never npx prisma', () => {
    const gate = read('infrastructure/scripts/quality-gate.mjs');
    expect(gate).not.toContain("run('npx', ['prisma'");
    expect(gate).toContain('node_modules/.bin/prisma');
  });
});
