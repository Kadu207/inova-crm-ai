# Spec 059 — n8n sem $env: HMAC no backend + token cron escopado

Decisão de Carlos (2026-12-25): (a) senhas separadas por bloco na VPS;
(b) verificação HMAC do Chatwoot no backend (regra só no backend), n8n só
orquestra; (c) token escopado para lgpd-purge/opportunity-sla-check.

## Escopo
- Backend valida `x-chatwoot-signature`/`x-chatwoot-timestamp` nas rotas
  `POST /leads/inbound` e `POST /conversations/sync`, secret por canal,
  janela de 300s, comparação timing-safe, 401 em assinatura
  inválida/expirada/ausente quando exigida. O corpo original assinado é
  repassado pelo n8n em `x-chatwoot-raw-body-base64`; o backend confere
  evento/conta/conversa do corpo assinado contra o payload transformado.
- Transição: `CHATWOOT_HMAC_REQUIRED=false` (padrão) aceita workflow antigo
  sem assinatura; com assinatura presente ela é sempre validada. Após
  importar os workflows novos e testar lead/sync, ligar `true` e remover
  secrets/token do ambiente do n8n, liberando
  `N8N_BLOCK_ENV_ACCESS_IN_NODE=true`.
- `N8N_CRON_API_TOKEN` escopado só a `POST /lgpd/purge` e
  `POST /opportunities/sla/check-all`; negado em qualquer outra rota.
  `API_TOKEN` (plataforma) e `N8N_API_TOKEN` (ingestão) inalterados.
- Workflows versionados sem `$env`: URL fixa, credencial Header Auth
  (criada na UI do n8n; valor nunca no repo), Code node só parseia o corpo
  bruto e repassa assinatura — nenhum secret no n8n.

## Fora de escopo
Upgrade n8n 2.x (spec própria, após bloqueio ligado); remoção das variáveis
do compose do n8n (passo pós-validação em produção).

## Critério de pronto
Testes do guard: HMAC válido aceita; inválido/expirado/ausente-com-required
401; secret do canal errado 401; cron token só nas 2 rotas, negado nas
demais; CI (Quality Gate, Secret scan, Build) verde.
