# Spec 052 — Hardening de infra/supply: senhas distintas, n8n isolado, boot fail-closed, MinIO/storage, CI/lockfile/pins

Base: `main` `ff7c66a` (PR #46). PR **sem merge/deploy automáticos**: quem decide e
executa os passos na VPS é o Carlos, na ordem do runbook
`docs/infra-hardening-052.md`. Nada aqui muda regra de negócio, schema ou RLS.

## Problema (evidência no código da base)

1. `crm_app` nasce e é rotacionado com a **mesma senha do dono** do Postgres:
   `infrastructure/init/01-databases.sh` e `setup-crm-app-role.sh` usam
   `POSTGRES_PASSWORD`; o compose monta a `DATABASE_URL` da API com ela. Vazou a
   senha da API = vazou a do dono (superuser), e o RLS vira enfeite.
2. n8n/worker conectam no Postgres como **dono/superuser** (`POSTGRES_USER`) e os
   workflows leem segredo via `$env` (`API_TOKEN`, webhook secrets) em Code node —
   `N8N_BLOCK_ENV_ACCESS_IN_NODE` não está setado.
3. A API **não confere o papel** com que conectou: se `DATABASE_URL` apontar para
   superuser/`BYPASSRLS` (erro de `.env`, restore, troca de senha), ela sobe e o
   isolamento por tenant some em silêncio.
4. Criptografia de storage em produção é **opt-in frágil**: compose default
   `STORAGE_ENCRYPTION_MODE=off`, e valor digitado errado (`onn`) é tratado como
   `off` sem erro. Arquivo novo pode nascer em claro sem ninguém perceber.
5. API usa **credencial root do MinIO** (`MINIO_ROOT_*`); imagem `minio/minio:latest`
   (tag móvel; upstream arquivado — ver runbook).
6. Supply: Dockerfiles rodam `npm install` **sem lockfile** no contexto
   (`backend/`, `frontend/`, `workers/`), resolvendo versões na hora do build —
   imagem de produção não é reproduzível a partir do commit. `build-images.yml`
   nem dispara em mudança de `package-lock.json` e não roda em PR (build de
   produção só é provado depois do merge). Actions por tag móvel (`@v5`),
   workflows sem `permissions` mínimas, `ai-services` com `>=` e ferramentas de
   teste na imagem de produção, rodando como root.

## Escopo

### A. Senhas/usuários distintos (compatível: fallback = comportamento atual)
- `POSTGRES_APP_PASSWORD`: senha própria do `crm_app`. Compose, init e
  `setup-crm-app-role.sh` usam ela; **sem a variável, cai para
  `POSTGRES_PASSWORD`** (deploy atual não quebra). Se setada e igual à do dono,
  o script de setup **aborta**.
- `N8N_DB_USER`/`N8N_DB_PASSWORD`: usuário próprio do n8n (default sugerido
  `n8n_app`), dono só do banco `n8n_crm`. Fallback para o dono enquanto o Carlos
  não rodar `setup-n8n-db-role.sh`. Init de volume novo já cria o papel.
- `MINIO_APP_USER`/`MINIO_APP_PASSWORD`: usuário próprio da API no MinIO, com
  policy só no bucket do CRM (`setup-minio-app-user.sh`). Fallback root até rodar.
- Bootstrap de VPS nova gera senhas distintas e chave de storage; `.env.example`
  documenta cada variável.

### B. n8n
- `N8N_BLOCK_ENV_ACCESS_IN_NODE=true` (n8n + worker), com válvula explícita
  `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` no `.env` **só** como waiver temporário
  enquanto os workflows não migram de `$env` para credencial Header Auth
  (passo a passo no runbook — sem isso, ligar o bloqueio quebra os workflows
  atuais, que usam `$env.API_TOKEN`).
- Upgrade do n8n 1.70.1 → 2.x fica **fora** deste PR (breaking: `$env` bloqueado
  por padrão); o bloqueio aqui é o pré-requisito dele.

### C. Boot fail-closed (backend, regra no servidor)
- Em `NODE_ENV=production`, a API aborta o boot se o papel conectado for
  superuser, `BYPASSRLS`, `CREATEDB`, `CREATEROLE` ou `REPLICATION`.
  Fora de produção, só avisa no log (dev local com dono continua funcionando).
- Em produção, `STORAGE_ENCRYPTION_MODE` precisa ser `on` com chave válida;
  `off`/ausente/valor desconhecido aborta o boot. Compose da API passa a ter
  default `on`. (Produção atual já está `on` com chave custodiada — runbook
  manda conferir antes do deploy.)

### D. Supply/CI/lockfile/pins
- Dockerfiles (api/frontend/workers) com contexto na **raiz**, `npm ci` a partir
  do `package-lock.json` commitado (workspaces), `.dockerignore` na raiz
  excluindo `.env*`, `node_modules`, `.git` etc. Compose e CI acompanham.
- `build-images.yml`: roda também em **PR** (sem push GHCR), dispara em
  lockfile/Dockerfile/`.dockerignore`; actions pinadas por **SHA** com comentário
  de versão; `permissions` mínimas; checkout sem persistir credencial.
- `quality-gate.yml`/`gitleaks.yml`: idem pins/permissions + checagem estática
  de hardening (`check-infra-hardening.mjs`) no gate.
- Imagens de infra pinadas por tag específica onde há tag confiável
  (MinIO `RELEASE.2025-09-07T16-13-09Z`, última imagem comunitária publicada;
  demais via variável `*_IMAGE` com default atual + Dependabot docker).
- `.github/dependabot.yml`: npm, docker, github-actions e pip semanais agrupados.
- `ai-services`: `requirements.txt` só runtime com `==`, dev separado,
  container como usuário não-root.

## Fora de escopo
Merge, deploy, rotação efetiva de senha na VPS, upgrade n8n 2.x, troca do MinIO
por outro S3 (só documentar o risco do upstream arquivado), Chatwoot/Evolution
(compose próprio), mudança de schema/RLS.

## Critérios de pronto (como prova)
1. Teste unitário: papel superuser/bypass em produção → erro de boot; papel
   restrito → ok; dev → só aviso. (`db-role-guard.spec.ts`)
2. Teste unitário: produção sem criptografia `on`/modo inválido → erro;
   `on` com chave → ok; dev `off` → ok. (`storage-crypto.spec.ts`)
3. `check-infra-hardening.mjs` verde: sem `:latest`, sem `npm install` em
   Dockerfile, actions por SHA, `BLOCK_ENV` presente, senhas distintas
   referenciadas, requirements pinados.
4. Suíte backend relevante + typecheck verdes; `docker compose config` válido
   com `.env.example` (CI) e com variáveis novas setadas.
5. Build das imagens provado no PR pelo `build-images.yml` (sem push).
6. Runbook com ordem segura para o Carlos: conferir → gerar senhas → scripts →
   recriar serviço certo com os dois composes/`--profile apps`/`--no-deps` →
   validar → rollback de cada passo. Nenhum segredo no repo/PR.
