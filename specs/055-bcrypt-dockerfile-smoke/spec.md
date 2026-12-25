# Spec 055 — bcrypt no runner + smoke de boot nativo

## Incidente (evidência, 2026-12-25)

Deploy dos PRs #47–#51: API `unhealthy`, frontend não iniciou, rollback para
`ff7c66a987b6` executado e produção restaurada (`ROLLBACK_PR46_OK`).
Log da API: `Cannot find module
'/app/node_modules/bcrypt/lib/binding/napi-v3/bcrypt_lib.node'`.

## Causa provada

`backend/Dockerfile` (spec 052) instala o runner com
`npm ci --omit=dev --ignore-scripts`. O `bcrypt@5.1.1` baixa/compila o
binário nativo no install script; sem script, o binding não existe e o
boot morre no `require` do auth. Reproduzido localmente em workspace
idêntico: `npm ci --ignore-scripts` → `require('bcrypt')` falha;
`npm rebuild bcrypt` → `require('bcrypt')` e `require('sharp')` OK
(`SMOKE_NATIVE_OK`). `sharp@0.34.5` não precisa de script (binário via
dependências opcionais `@img/*`, provado com `--ignore-scripts`).
Workers só têm `amqplib` (JS puro); frontend não usa nativo de runtime.

## Correção

- Runner do backend: após o `npm ci --ignore-scripts`, rodar
  `npm rebuild bcrypt` (só o nativo que precisa de script; postinstall do
  Prisma segue desligado no runner, client já compilado em `dist/`).
- Smoke no próprio build: `node -e "require('bcrypt'); require('sharp')"`
  — se o binding sumir de novo, o build da imagem falha no CI (PR já roda
  build-images), nunca em produção.
- Guarda estática em `check-infra-hardening.mjs`: Dockerfile do backend
  com `--ignore-scripts` exige `npm rebuild bcrypt` e o smoke de require.

## Fora de escopo

Sem mudança de workflow (GitHub App não envia `.github/workflows/*`),
sem troca de biblioteca de hash, sem merge/deploy nesta entrega.

## Critério de pronto

- Check estático falha no Dockerfile antigo e passa no novo.
- Build de imagens do PR verde com `SMOKE_NATIVE_OK` no log (prova em
  Alpine/musl, que é onde o binding precisa existir).
- Deploy só com aprovação de Carlos, bloco completo, conferência
  slatec/CRM/app e login após subir.
