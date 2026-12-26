#!/usr/bin/env node
/**
 * check-infra-hardening.mjs — guarda estatica da spec 052.
 * Falha se alguma protecao regredir: tag movel, npm install sem lockfile,
 * action sem SHA, n8n sem BLOCK_ENV, senha compartilhada, requirement solto.
 * Uso: node infrastructure/scripts/check-infra-hardening.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };

const compose = read('infrastructure/docker-compose.yml');
check(!/:latest\b/.test(compose), 'docker-compose.yml contem imagem :latest');
check((compose.match(/N8N_BLOCK_ENV_ACCESS_IN_NODE/g) ?? []).length >= 2,
  'n8n/worker sem N8N_BLOCK_ENV_ACCESS_IN_NODE');
check(compose.includes('POSTGRES_APP_PASSWORD'), 'compose sem POSTGRES_APP_PASSWORD (senha distinta crm_app)');
check(compose.includes('N8N_DB_PASSWORD'), 'compose sem N8N_DB_PASSWORD (usuario proprio n8n)');
check(compose.includes('MINIO_APP_PASSWORD'), 'compose sem MINIO_APP_PASSWORD (usuario proprio MinIO)');
check(compose.includes('STORAGE_ENCRYPTION_MODE: ${STORAGE_ENCRYPTION_MODE:-on}'),
  'storage encryption nao e default on no compose da API');
check(!compose.includes('DB_POSTGRESDB_USER: ${POSTGRES_USER}'),
  'n8n ainda conecta como dono do Postgres');

for (const df of ['backend/Dockerfile', 'frontend/Dockerfile', 'workers/Dockerfile']) {
  const content = read(df);
  check(!/\bnpm install\b/.test(content), `${df} usa npm install (sem lockfile)`);
  check(content.includes('npm ci'), `${df} nao usa npm ci`);
  check(content.includes('package-lock.json'), `${df} nao copia package-lock.json`);
}

// Spec 055: runner com --ignore-scripts nao instala o binding nativo do
// bcrypt (incidente 2026-12-25, API unhealthy em producao). Exige rebuild
// explicito e smoke de require no build, para falhar no CI e nao no boot.
const backendDf = read('backend/Dockerfile');
if (backendDf.includes('--ignore-scripts')) {
  check(backendDf.includes('npm rebuild bcrypt'),
    'backend/Dockerfile com --ignore-scripts sem npm rebuild bcrypt (binding nativo ausente)');
  check(backendDf.includes("require('bcrypt')") && backendDf.includes('SMOKE_NATIVE_OK'),
    'backend/Dockerfile sem smoke de boot nativo (require bcrypt/sharp no build)');
  // Spec 057: --ignore-scripts tambem pula o download dos engines do Prisma;
  // migrate deploy em runtime nao escreve em /app/node_modules como nestjs
  // (incidente 2026-12-25). Exige engines copiados do builder + smoke.
  check(backendDf.includes('COPY --from=builder /app/node_modules/@prisma/engines'),
    'backend/Dockerfile com --ignore-scripts sem copiar @prisma/engines do builder');
  check(backendDf.includes('SMOKE_PRISMA_ENGINES_OK'),
    'backend/Dockerfile sem smoke dos engines do Prisma no build');
}

// Spec 062: a CLI do Prisma hoista para a raiz da imagem
// (/app/node_modules/.bin/prisma); o WORKDIR do runner e /app/backend, onde
// ./node_modules/.bin/prisma nao existe (deploy d02d880d6dc8: migrate morreu
// antes de tocar o banco). Exige smoke da CLI no build, como nestjs, pelo
// caminho absoluto que o migrate usa, e proibe o caminho relativo e
// `npx prisma` (download nao pinado) nos scripts operacionais e nos docs
// com comando executavel.
check(backendDf.includes('test -x /app/node_modules/.bin/prisma'),
  'backend/Dockerfile sem prova test -x /app/node_modules/.bin/prisma (spec 062)');
check(backendDf.includes('/app/node_modules/.bin/prisma --version')
    && backendDf.includes('7.10.1') && backendDf.includes('SMOKE_PRISMA_CLI_OK'),
  'backend/Dockerfile sem smoke da CLI do Prisma 7.10.1 (SMOKE_PRISMA_CLI_OK, spec 062)');

const prismaRelativo = /(^|[^A-Za-z0-9_/.-])\.?\/?node_modules\/\.bin\/prisma\b/;
const npxPrisma = /\bnpx\s+(--yes\s+)?prisma\b/;
const scriptsDir = path.join(ROOT, 'infrastructure/scripts');
for (const nome of fs.readdirSync(scriptsDir).filter((n) => /\.(sh|ps1)$/.test(n))) {
  const rel = `infrastructure/scripts/${nome}`;
  const content = read(rel);
  check(!prismaRelativo.test(content),
    `${rel} usa ./node_modules/.bin/prisma (inexistente no runner; use /app/node_modules/.bin/prisma)`);
  check(!npxPrisma.test(content),
    `${rel} usa npx prisma (download nao pinado; use /app/node_modules/.bin/prisma)`);
}
for (const doc of ['DEPLOY-HETZNER.md', 'docs/manual-implantacao-producao.md',
  'docs/operations/ci-docker-images.md', 'docs/e2e-chatwoot-crm.md',
  'docs/runbook-saas.md']) {
  const content = read(doc);
  check(!prismaRelativo.test(content),
    `${doc} documenta ./node_modules/.bin/prisma (inexistente no runner; use /app/node_modules/.bin/prisma)`);
  check(!npxPrisma.test(content),
    `${doc} documenta npx prisma (download nao pinado; use /app/node_modules/.bin/prisma)`);
}
const migrate = read('infrastructure/scripts/migrate-api-vps.sh');
check(migrate.includes('/app/node_modules/.bin/prisma migrate deploy')
    && migrate.includes('/app/node_modules/.bin/prisma migrate status'),
  'migrate-api-vps.sh sem migrate deploy/status pelo caminho absoluto (spec 062)');
check(migrate.includes('test -x /app/node_modules/.bin/prisma')
    && migrate.includes('test -f prisma.config.ts'),
  'migrate-api-vps.sh sem prova test -x da CLI + prisma.config.ts antes do deploy (spec 062)');
check(!/migrate status[^\n]*\|\|\s*true/.test(migrate),
  'migrate-api-vps.sh mascara migrate status com || true (spec 062)');

for (const wf of ['build-images.yml', 'quality-gate.yml', 'gitleaks.yml']) {
  const content = read(`.github/workflows/${wf}`);
  for (const line of content.split('\n')) {
    const m = line.match(/uses:\s*(\S+)/);
    if (m) check(/@[0-9a-f]{40}\b/.test(m[1]), `${wf}: action sem pin SHA: ${m[1]}`);
  }
  check(content.includes('permissions:'), `${wf} sem permissions minimas`);
}

for (const req of ['ai-services/requirements.txt', 'ai-services/requirements-dev.txt']) {
  for (const line of read(req).split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('-r ')) continue;
    check(t.includes('=='), `${req}: requirement sem pin ==: ${t}`);
  }
}
check(!read('ai-services/requirements.txt').includes('pytest'),
  'requirements.txt de producao contem ferramenta de teste');

const dockerignore = read('.dockerignore');
check(dockerignore.includes('.env'), '.dockerignore da raiz nao exclui .env');

if (failures.length) {
  console.error('INFRA_HARDENING_FAIL');
  for (const f of failures) console.error(` - ${f}`);
  process.exit(1);
}
console.log('INFRA_HARDENING_OK');
