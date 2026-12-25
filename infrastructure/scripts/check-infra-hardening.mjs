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
