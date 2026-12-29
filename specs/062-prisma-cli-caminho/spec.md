# Spec 062 — CLI do Prisma pelo caminho absoluto do runner (`/app/node_modules/.bin/prisma`)

## Causa provada (deploy `d02d880d6dc8`, produção anterior `a50498e46bb0`)

- O runner do `backend/Dockerfile` instala só o workspace do backend
  (`npm ci --workspace=@inova-crm/backend --omit=dev`): o npm hoista a CLI
  `prisma@7.10.1` para a raiz da imagem — o binário real é
  `/app/node_modules/.bin/prisma`. Em `backend/node_modules/.bin/` só existe
  `dotenv` (aninhado). O `WORKDIR` final do runner é `/app/backend`.
- `infrastructure/scripts/migrate-api-vps.sh` chamava
  `./node_modules/.bin/prisma` via `docker compose exec api`, ou seja,
  `/app/backend/node_modules/.bin/prisma` — **inexistente**. O
  `migrate deploy` morreu antes de tocar o banco: nenhuma migration foi
  aplicada nem ficou `failed` (e não há migration nova de `a50498e46bb0`
  para a main `d02d880d6dc8`).
- O script é idêntico em `a50498e46bb0` e `d02d880d6dc8`: já estava quebrado
  no repo. O deploy do `d02d880d6dc8` sincronizou o script do repo por cima
  da correção que existia só localmente na VPS, e o defeito apareceu.
- Reprodução (instalação estilo runner, lockfiles de `a50498e46bb0` e de
  `d02d880d6dc8`): `backend/node_modules/.bin` só com `dotenv`,
  `./node_modules/.bin/prisma` ausente a partir de `backend/`
  (`BACKEND_BIN_MISSING`), binário presente na raiz.
- O smoke do runner (specs 055/057/058/060) provava bcrypt/sharp/
  ValidationPipe/engines, mas **não** a CLI do Prisma pelo caminho que o
  migrate usa; `check-infra-hardening.mjs` também não exigia nada disso —
  por isso o CI verde não pegou.

## Varredura (main `d02d880d6dc8`, busca de código completa)

Mesmo defeito (`./node_modules/.bin/prisma` em `exec api`, cwd
`/app/backend`):

- `infrastructure/scripts/migrate-api-vps.sh` (deploy + status; o status
  ainda tinha `|| true`, mascarando falha)
- `infrastructure/scripts/deploy-vps.sh` (ainda com `2>/dev/null || echo
  'skipped'`, mascarando falha)
- `infrastructure/scripts/deploy-vps.ps1` (`migrate && seed || true`
  mascarava falha do migrate também)
- `infrastructure/scripts/deploy-crm-flows.sh`
- `infrastructure/scripts/bootstrap-vps.sh`
- Docs com comando executável quebrado: `DEPLOY-HETZNER.md`,
  `docs/manual-implantacao-producao.md` (deploy + status),
  `docs/operations/ci-docker-images.md`, `docs/e2e-chatwoot-crm.md`,
  `docs/runbook-saas.md` (passo genérico `prisma migrate deploy`)

Já robustos (não mexer na lógica):

- `backend/scripts/prisma-generate.mjs` e
  `infrastructure/scripts/quality-gate.mjs`: fallback backend → raiz.
- `infrastructure/scripts/load-ci-images-vps.sh`: delega ao
  `migrate-api-vps.sh`.
- `infrastructure/scripts/convert-demo-to-official.sh`: fazia
  `cd /app && ./node_modules/.bin/prisma db seed` (funciona); nesta fatia só
  troca para o caminho absoluto, sem mudar cwd nem comportamento, para a
  guarda poder proibir o relativo sem exceção.

Achado registrado, **fora desta fatia** (seed/tsx): `tsx` é devDependency do
backend e não existe no runner (`--omit=dev`); `npx tsx prisma/seed.ts` em
`deploy-vps.ps1`, `bootstrap-vps.sh`, `convert-demo-to-official.sh`,
`create-cliente-demo-tenant.sh` e `run-convert-official-on-vps.sh` baixaria
pacote não pinado da rede (ou falharia sem rede) e o `seed` do
`prisma.config.ts` também aponta para `tsx`. Corrigir seed em produção é
spec própria (ex.: seed compilado ou `tsx` como dependência de runtime
pinada); não forçar aqui para não misturar com a correção do migrate.

## Escopo

1. Scripts operacionais de `exec api`: caminho absoluto
   `/app/node_modules/.bin/prisma`, mantendo o cwd `/app/backend` (onde
   estão `prisma.config.ts` e `prisma/`). Sem symlink no Dockerfile.
2. `migrate-api-vps.sh`: antes do deploy, prova no container
   `test -x /app/node_modules/.bin/prisma`, `test -f prisma.config.ts`
   (relativo — prova o cwd) e imprime o `pwd`. `migrate status` sem
   `|| true`: falha de status é visível e aborta antes do re-grant;
   reexecução idempotente segue verde (status 0 quando está tudo aplicado,
   que é o estado após um `migrate deploy` bem-sucedido ou repetido).
3. `deploy-vps.sh`: sem `2>/dev/null || echo skipped` — falha do migrate
   aborta o deploy com mensagem. `deploy-vps.ps1`: `migrate && { seed ||
   true; }` — seed continua best-effort, migrate não é mais mascarado.
4. Docs principais: comandos executáveis com o caminho absoluto.
5. `backend/Dockerfile` (runner, após `USER nestjs` e `WORKDIR
   /app/backend`): smoke como o usuário de runtime, do cwd real, pelo
   caminho exato que o migrate usa:
   `test -x /app/node_modules/.bin/prisma` e
   `/app/node_modules/.bin/prisma --version` exigindo `7.10.1`, imprimindo
   `SMOKE_PRISMA_CLI_OK`. `DATABASE_URL` dummy só para o `--version` carregar
   o `prisma.config.ts` (que lê `env('DATABASE_URL')`); nenhum banco é
   acessado.
6. Guarda estática em `check-infra-hardening.mjs` (roda no Quality Gate do
   PR): exige o smoke acima no Dockerfile; proíbe
   `./node_modules/.bin/prisma`/`node_modules/.bin/prisma` relativo e
   `npx prisma` em todos os `infrastructure/scripts/*.{sh,ps1}` e nos docs
   operacionais listados; exige caminho absoluto + prova `test -x` +
   `prisma.config.ts` no `migrate-api-vps.sh` e proíbe `migrate status`
   mascarado com `|| true` nele.

## Critério de pronto / evidência

- TDD: a guarda nova, rodada contra os arquivos antigos, **falha**
  apontando cada script/doc quebrado e o smoke ausente; depois da correção,
  `INFRA_HARDENING_OK`.
- `bash -n` nos scripts `.sh` alterados; `node --check` na guarda.
- Reprodução estilo runner repetida localmente: controle negativo
  (`./node_modules/.bin/prisma` a partir de `backend/` falha) e positivo
  (`/app`-equivalente absoluto `--version` = 7.10.1 a partir de `backend/`).
- CI do PR verde: Quality Gate (com a guarda), secret scan e Build images
  (o build da imagem roda o smoke novo como `nestjs`).
- Sem merge e sem deploy nesta fatia: merge só com Carlos presente;
  redeploy depois, pelo bloco parametrizado pelo SHA do merge, a partir do
  estado pós-rollback (`a50498e46bb0` em produção).

## Limites

- Não prova o migrate contra o banco de produção — isso só no redeploy
  aprovado, com o bloco conferindo status/health e rollback pronto.
- Não corrige seed/tsx (achado acima), não muda compose, não cria migration,
  não altera permissão/RLS nem regra de negócio (backend intacto).
- Docs históricos que citam o caminho relativo como registro (ex.:
  `docs/spec-prisma7.md`, specs antigas) ficam como estão; a guarda cobre
  scripts e docs operacionais executáveis, não o arquivo histórico.
