# Build context: raiz do repo (spec 052 — npm ci com package-lock.json commitado)
FROM node:24-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json
COPY workers/package.json ./workers/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY backend/prisma.config.ts ./backend/prisma.config.ts
COPY backend/prisma ./backend/prisma
COPY backend/scripts ./backend/scripts
# Dummy URL only for prisma generate during image build
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build?schema=public
# postinstall runs prisma generate — schema must exist first
RUN npm ci --workspace=@inova-crm/backend --include-workspace-root=false --no-audit --no-fund

COPY backend/tsconfig.json backend/tsconfig.build.json backend/nest-cli.json ./backend/
COPY backend/src ./backend/src

WORKDIR /app/backend
RUN node scripts/prisma-generate.mjs
RUN npm run build

FROM node:24-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nestjs

# Runtime deps reproduziveis do lockfile, sem devDependencies (spec 052).
# --ignore-scripts: client Prisma ja compilado em dist/; migrate usa a CLI
# (dependencia de runtime) com o schema copiado abaixo.
# Spec 055: --ignore-scripts tambem pula o install do bcrypt, que baixa o
# binding nativo (incidente 2026-12-25: API unhealthy, MODULE_NOT_FOUND
# bcrypt_lib.node). npm rebuild bcrypt restaura so esse nativo; sharp vem
# por dependencias opcionais e nao precisa de script. O smoke de require
# faz o build falhar no CI se o binding sumir, nunca em producao.
# Spec 058: com sharp 0.35 no backend e 0.34 na raiz (Next), o npm aninha
# o do backend em backend/node_modules; na instalacao so-backend o da raiz
# nao existe e require('sharp') da raiz falha. O smoke aponta o aninhado,
# que e o que o runtime do backend resolve.
# Spec 060: class-validator 0.15.1 nao satisfaz o peer ^0.13||^0.14 do
# @nestjs/mapped-types (raiz), entao o npm aninhava em backend/node_modules
# e o @nestjs/common da raiz nao resolvia o peer opcional: ValidationPipe
# chamava process.exit(1) no bootstrap (deploy 1abfbb576531). O smoke
# instancia o ValidationPipe pela resolucao normal e exige instancia unica
# de class-validator/class-transformer vista da raiz e do backend (duas
# copias = decorators dos DTOs numa instancia, validate() na outra).
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json
COPY workers/package.json ./workers/package.json
COPY packages/shared/package.json ./packages/shared/package.json
RUN npm ci --workspace=@inova-crm/backend --include-workspace-root=false \
      --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm rebuild bcrypt \
    && node -e "require('bcrypt'); require('./backend/node_modules/sharp'); const {ValidationPipe}=require('@nestjs/common'); new ValidationPipe({whitelist:true}); const {createRequire}=require('module'); const backReq=createRequire(process.cwd()+'/backend/package.json'); for (const p of ['class-validator','class-transformer','@nestjs/common','@nestjs/core']) { const root=require.resolve(p); const back=backReq.resolve(p); if (root!==back) throw new Error(p+' duplicado: '+root+' vs '+back); } console.log('SMOKE_NATIVE_OK'); console.log('SMOKE_VALIDATION_PIPE_OK')" \
    && npm cache clean --force

# Spec 057: --ignore-scripts tambem pula o download dos engines do Prisma;
# sem eles o migrate deploy tenta baixar em runtime e o usuario nestjs nao
# escreve em /app/node_modules (incidente 2026-12-25, deploy 295c0c686f6c).
# Copia os engines ja baixados no builder e prova no build que existem.
COPY --from=builder /app/node_modules/@prisma/engines ./node_modules/@prisma/engines
RUN test -n "$(find node_modules/@prisma/engines -type f -name '*engine*' -print -quit)" \
    && echo SMOKE_PRISMA_ENGINES_OK

COPY --from=builder /app/backend/dist ./backend/dist
COPY --from=builder /app/backend/prisma ./backend/prisma
COPY --from=builder /app/backend/prisma.config.ts ./backend/prisma.config.ts
COPY --from=builder /app/backend/scripts ./backend/scripts

USER nestjs
WORKDIR /app/backend

# Spec 062: a CLI do Prisma hoista para /app/node_modules/.bin/prisma e o
# WORKDIR final e /app/backend — o caminho relativo nao existe aqui
# (deploy d02d880d6dc8: migrate morreu antes de tocar o banco). Smoke como
# nestjs, do cwd real, pelo caminho exato que o migrate-api-vps.sh usa.
# DATABASE_URL dummy so para o --version carregar o prisma.config.ts
# (env('DATABASE_URL')); nenhum banco e acessado.
RUN test -x /app/node_modules/.bin/prisma \
    && out="$(CHECKPOINT_DISABLE=1 DATABASE_URL=postgresql://smoke:smoke@127.0.0.1:5432/smoke \
       /app/node_modules/.bin/prisma --version)" \
    && printf '%s\n' "$out" | grep -qF '7.10.1' \
    && echo SMOKE_PRISMA_CLI_OK

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/main.js"]
