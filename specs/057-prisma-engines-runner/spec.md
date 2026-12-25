# Spec 057 — Engines do Prisma pre-instalados no runner

## Incidente (2026-12-25)

Deploy de `295c0c686f6c`: imagens carregadas, API/frontend saudaveis, mas
`prisma migrate deploy` falhou com
`Can't write to /app/node_modules/@prisma/engines`. Causa: o runner usa
`npm ci --ignore-scripts` (spec 052), que pula o download dos engines do
Prisma; no primeiro uso a CLI tenta baixar e o usuario `nestjs` nao escreve
em `/app/node_modules`. Mesmo padrao do bcrypt (spec 055).

## Correcao

- `backend/Dockerfile` (runner): copiar `@prisma/engines` ja baixado no
  stage builder (que roda `npm ci` com scripts) para o runner.
- Smoke no build: exigir arquivo de engine presente
  (`SMOKE_PRISMA_ENGINES_OK`), para falhar no CI e nunca no deploy.
- Guarda estatica em `check-infra-hardening.mjs`: com `--ignore-scripts`,
  exige a copia dos engines e o smoke.

## Fora de escopo

- Rodar migrate como root no container (fica so como conclusao pontual do
  deploy de 2026-12-25, via bloco).
- Trocar a versao do Prisma ou o desenho de migrations/RLS.

## Criterio de pronto

- Build de imagens do PR verde com `SMOKE_PRISMA_ENGINES_OK` no log.
- Guarda vermelha no Dockerfile anterior e verde no novo.
- Proximo deploy: `prisma migrate deploy` como `nestjs`, sem download.
