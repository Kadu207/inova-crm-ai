# Infra hardening 050 — runbook do Carlos (ordem segura, sem quebrar o deploy)

Spec: `specs/052-infra-hardening-supply/spec.md`. Este PR **não** faz merge nem
deploy sozinho. As proteções novas têm fallback para o comportamento atual
enquanto as variáveis novas não existem no `infrastructure/.env` da VPS —
**exceto** três que são fail-closed de propósito e exigem conferência prévia
(passos 0.1–0.3). Faça um bloco por vez, valide, só então o próximo.
Nunca cole senha/chave no chat nem em commit; gere e guarde no gerenciador.

Recriação de serviço na VPS é **sempre** com os dois composes, perfil e
imagem CI explícita (regra do projeto):

```bash
cd /opt/inova-crm-ai
docker compose --env-file infrastructure/.env \
  -f infrastructure/docker-compose.yml -f infrastructure/docker-compose.vps.yml \
  --profile apps up -d --no-deps <servico>
```

## 0. Conferir ANTES de merge/deploy (fail-closed novo)

1. **Criptografia ligada**: no `infrastructure/.env` da VPS,
   `STORAGE_ENCRYPTION_MODE=on`, `STORAGE_ENCRYPTION_KEY` preenchida e
   `STORAGE_ENCRYPTION_KEY_ID=2026-12` (estado atual conhecido). Se estiver
   `off`/vazio, a API nova **não sobe** — ligue antes seguindo
   `docs/criptografia-recuperacao.md`.
2. **API como `crm_app`**: `POSTGRES_APP_USER=crm_app` (ou ausente, que é o
   default). Se a API estiver conectando como dono, ela nova aborta o boot.
3. **n8n `$env`**: os workflows atuais leem `$env.API_TOKEN` e webhook secrets
   em Code node. Com `N8N_BLOCK_ENV_ACCESS_IN_NODE=true` (novo default) eles
   **param de funcionar** até o passo 3. Para deployar o resto antes, ponha
   temporariamente no `.env`: `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` e trate
   como dívida com data — é o único waiver deste PR.
4. Backup recente do Postgres e do volume do MinIO conferidos.

## 1. Senha própria do `crm_app`

1. Gerar senha forte nova (hex, sem caracteres que quebrem URL) e adicionar ao
   `infrastructure/.env`: `POSTGRES_APP_PASSWORD=<nova>` — **distinta** da
   `POSTGRES_PASSWORD` (o script aborta se for igual).
2. Sincronizar `infrastructure/scripts/setup-crm-app-role.sh` para a VPS e rodar:
   `bash infrastructure/scripts/setup-crm-app-role.sh`
   (altera a senha do papel; a API antiga continua com a conexão atual até recriar).
3. Recriar só a `api` (comando acima) e validar: `/health`, login, agenda,
   `/agendar`. Se falhar, rollback = voltar `POSTGRES_APP_PASSWORD` para a
   senha antiga no `.env`, rodar o script de novo e recriar a `api`.
4. A partir daqui, vazar a senha da API não entrega o dono do banco. A senha
   do dono continua só em migration/backup/admin.

## 2. Usuário próprio do n8n no Postgres

1. Gerar senha distinta e adicionar ao `.env`: `N8N_DB_USER=n8n_app`,
   `N8N_DB_PASSWORD=<nova>`.
2. Parar `n8n` e `n8n-worker` (`docker compose ... stop n8n n8n-worker` com os
   dois composes). Sincronizar e rodar `bash infrastructure/scripts/setup-n8n-db-role.sh`
   (cria o papel, transfere posse só de `n8n_crm` objeto a objeto — nunca
   `REASSIGN OWNED`, que sempre falha no superuser bootstrap, spec 066;
   script recusa rodar com o n8n de pé e recusa senha repetida).
3. Recriar `n8n` e `n8n-worker`, validar: UI abre, um workflow de teste roda,
   lead de teste pelo site/Telegram continua entrando.
4. Rollback: remover `N8N_DB_USER`/`N8N_DB_PASSWORD` do `.env` (volta ao dono
   pelo fallback) e recriar os dois serviços. A posse dos objetos já
   transferida não atrapalha o dono (superuser).

## 3. Tirar segredo do `$env` do n8n e ligar o bloqueio

1. Na UI do n8n, criar credencial **Header Auth** para a API (header conforme o
   workflow atual) e outra para cada webhook secret, guardando os valores só
   dentro do n8n.
2. Em cada workflow (`lead-inbound`, `sync-conversation`, `lgpd-purge`,
   `opportunity-sla-check` e os que existirem só na VPS), trocar o Code node
   que lê `$env.*` pelo HTTP node autenticado com a credencial. Exportar os
   workflows atualizados para `n8n/workflows/` no repo (sem segredo no JSON).
3. Testar cada workflow com o waiver ainda ligado; depois remover
   `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` do `.env`, recriar `n8n`+`worker` e
   testar de novo. Só então remover `API_TOKEN`/webhook secrets do ambiente
   do n8n no compose (PR seguinte, pequeno).
4. Isso também é o pré-requisito do upgrade n8n 1.70.1 → 2.x, que **não** está
   neste PR (na 2.x o bloqueio de `$env` é o padrão).

## 4. Usuário próprio da API no MinIO

1. Gerar senha distinta; `.env`: `MINIO_APP_USER=crm_app`,
   `MINIO_APP_PASSWORD=<nova>`.
2. Com `mc` configurado (`setup-minio-mc.sh`), rodar
   `bash infrastructure/scripts/setup-minio-app-user.sh` — cria usuário com
   policy só no bucket `inova-crm` (ler/gravar/apagar objeto, listar bucket;
   sem admin e sem outros buckets).
3. Recriar só a `api`; validar upload e download de foto/anexo e um CSV bulk.
4. Rollback: remover `MINIO_APP_*` do `.env` (fallback root) e recriar a `api`.
5. **Risco registrado**: o upstream comunitário do MinIO foi arquivado e a
   imagem `minio/minio` saiu do Docker Hub; o compose agora pina
   `RELEASE.2025-09-07T16-13-09Z` (última imagem comunitária publicada) em vez
   de `:latest`. A imagem já presente na VPS continua rodando; **não** rode
   `docker compose pull minio` nem limpe imagens sem antes decidir a migração
   (ex.: Garage/AIStor/outro S3) — decisão separada, com plano de cópia do
   bucket. Idem `mc`: `dl.min.io` pode não servir mais o binário.

## 5. Supply/CI (vale a partir do merge, sem passo na VPS)

- Imagens da API/frontend/workers passam a buildar da raiz com `npm ci` e o
  `package-lock.json` commitado: mesmo commit = mesmas dependências. O
  `build-images.yml` agora roda também em PR (sem push) e dispara em mudança
  de lockfile/Dockerfile — build de produção provado antes do merge.
- Actions pinadas por SHA; Dependabot semanal agrupado (npm/docker/actions/pip)
  abre PRs de atualização para revisão — nenhum auto-merge.
- `ai-services` com runtime pinado e sem pytest/ruff na imagem, usuário não-root.
- Na VPS nada muda: continua `docker load` das imagens CI e recriação com os
  dois composes/`--profile apps`/`--no-deps`.

## Validação final (checklist)

- [ ] API sobe, `/health` ok, login/agenda/`/agendar` ok (papel restrito + storage `on`)
- [ ] Foto nova sobe e baixa (MinIO usuário próprio + envelope cifrado)
- [ ] n8n abre, workflows rodam sem `$env`, lead de teste entra
- [ ] `docker compose ... config` sem erro com o `.env` real
- [ ] Senhas novas guardadas no gerenciador; nenhuma no chat/repo
