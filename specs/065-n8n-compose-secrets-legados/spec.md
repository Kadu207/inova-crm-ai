# Spec 065 — Limpeza do compose: secrets legados fora do n8n + default 1.123.112

Data: 2026-12-27. Base: main `29af3a1b31e5` (fatia 0 da idempotência em produção).

## Problema (evidência)

No deploy de `29af3a1b31e5` (2026-12-27), o validador de render do bloco
reprovou o compose da main: `n8n` e `n8n-worker` ainda recebiam secrets
legados pré-Header Auth (`N8N_API_TOKEN`, `CHATWOOT_LEAD_WEBHOOK_SECRET`,
`CHATWOOT_SYNC_WEBHOOK_SECRET`, `WEBHOOK_SECRET` — 4 chaves × 2 serviços =
8 linhas). O bloco removeu as 8 linhas só do staging na VPS; sem corrigir a
origem, todo deploy futuro com o validador estrito reprova de novo e há
divergência repo×VPS.

Além disso, o default de `N8N_IMAGE` no compose ainda era
`n8nio/n8n:1.70.1`, enquanto produção roda `1.123.112` (upgrade provado em
2026-12-26, `N8N_UPGRADE_1_123_112_OK`, workflows 9/4, Migration Report
9/9 compatível). Na VPS o `.env` fixa `N8N_IMAGE=n8nio/n8n:1.123.112`;
o default defasado é risco de reversão silenciosa se o `.env` perder a linha.

## Escopo

Somente `infrastructure/docker-compose.yml`:

1. Remover as 8 linhas legadas de `n8n` e `n8n-worker`. A `api` mantém
   todas as dela (`N8N_API_TOKEN`, secrets Chatwoot, `WEBHOOK_SECRET`,
   `N8N_CRON_API_TOKEN`) — é quem valida HMAC e tokens no backend.
2. Default de imagem dos dois serviços:
   `${N8N_IMAGE:-n8nio/n8n:1.123.112}` (pinado, sem `latest`).

Fora de escopo: `API_BASE_URL` e `NODE_FUNCTION_ALLOW_BUILTIN: crypto`
permanecem (não são secrets; remoção exige prova própria de que nenhum
workflow usa). Nenhuma mudança de workflow, código, migration ou `.env`.

## Por que é seguro

- Workflows atuais (059 novo) não leem `$env`: usam credencial Header Auth
  (`CRM N8N Header Auth` / `CRM N8N Cron Header Auth`) e o HMAC do Chatwoot
  é validado no backend. `N8N_BLOCK_ENV_ACCESS_IN_NODE=true` já está ligado
  e provado em produção desde 2026-12-26.
- O compose instalado na VPS já está sem as 8 linhas desde o deploy de
  `29af3a1b31e5`; este PR só alinha a origem ao que já roda.
- Containers atuais de n8n/n8n-worker não são recriados por este PR. Eles
  só perdem os secrets do ambiente no próximo recreate, que deve vir com
  reteste Lead/Sync pelo widget e crons em test (pendência já registrada).

## Critério de pronto / prova

- Validador por serviço: reprova no compose da main (8 linhas + default
  1.70.1) e aprova no corrigido (sem secrets legados/cron em
  n8n/n8n-worker, default 1.123.112 nos dois, `api` intacta).
- YAML válido; diff restrito às 8 remoções + 2 defaults.
- CI do PR verde (Build api+frontend, Quality Gate, Secret scan).
- Merge e deploy só com aprovação de Carlos; após merge, próximo deploy
  não precisa mais da etapa de limpeza no staging.
