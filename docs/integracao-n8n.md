# Integração n8n — Inova CRM AI

**Volume:** 07  
**Versão:** 0.2 (Fase 3)  
**Status:** infra + workflows versionados — endpoints API na Fase 4

---

## Propósito

Documenta a instância n8n dedicada, modo fila Redis, padrões de workflow e limite estrito de orquestração (sem regra de negócio).

---

## Sumário

1. [Propósito](#propósito)
2. [Instância dedicada](#instância-dedicada)
3. [Stack Docker](#stack-docker)
4. [Modo fila (Redis)](#modo-fila-redis)
5. [Padrão de workflow](#padrão-de-workflow)
6. [O que é proibido](#o-que-é-proibido)
7. [Workflows versionados](#workflows-versionados)
8. [Credenciais](#credenciais)
9. [Smoke e operação](#smoke-e-operação)
10. [ADR](#adr)

---

## Instância dedicada

- Host: `n8n-crm.inovatitech.com.br`
- Porta host VPS: `127.0.0.1:9404` → container `5678`
- Separada de Inova-TI (`9301`) e outros produtos

## Stack Docker

Serviços em `infrastructure/docker-compose.yml`:

| Serviço    | Container          | Persistência      |
| ---------- | ------------------ | ----------------- |
| n8n        | `inova-n8n`        | volume `n8n_data` |
| n8n-worker | `inova-n8n-worker` | mesmo volume      |

Banco: `n8n_crm` no Postgres compartilhado (`inova-postgres`).  
Fila: Redis compartilhado (`inova-redis`) — Bull queue, **não** RabbitMQ de domínio.

Subir:

```powershell
cd infrastructure
docker compose -f docker-compose.yml -f docker-compose.vps.yml up -d
```

Detalhes: [n8n/README.md](../n8n/README.md).

## Modo fila (Redis)

- `EXECUTIONS_MODE=queue`
- n8n main recebe webhooks e enfileira
- `n8n-worker` (`command: worker`) processa execuções
- `N8N_ENCRYPTION_KEY` **idêntica** em main e worker
- Redis porta 6379 **não** publicada no host

Escala: adicionar réplicas de `n8n-worker` no compose.

## Padrão de workflow

```
Trigger (Webhook)
  → Set (apiBase, campos mínimos de roteamento)
  → HTTP Request → api-crm.inovatitech.com.br (Bearer API_TOKEN)
  → Respond to Webhook
```

**Nós permitidos:** Webhook, Code (só verificação HMAC), Set, HTTP Request, Respond to Webhook.  
**Proibido:** Function, Code, IF com lógica CRM.

## O que é proibido

- Function/Code/IF com lógica CRM (qualificação, funil, SLA, faturamento)
- Acesso direto a PostgreSQL, Redis, RabbitMQ ou MinIO
- Consumo de filas RabbitMQ de domínio
- Decisões de negócio que deveriam estar no backend

Ver `.cursor/rules/n8n-boundary.mdc` e [ADR 003](./adr/003-n8n-orchestrator-boundary.md).

## Workflows versionados

Arquivos em `n8n/workflows/` — importar no painel n8n e ativar.

| Arquivo                  | Webhook path                      | HTTP API                          |
| ------------------------ | --------------------------------- | --------------------------------- |
| `lead-inbound.json`      | `POST /webhook/lead-inbound`      | `POST /v1/leads/inbound`          |
| `sync-conversation.json` | `POST /webhook/sync-conversation` | `POST /v1/conversations/sync`     |

Origem típica: webhooks Chatwoot (HMAC) → n8n → API (Bearer). Ver [webhook-signing.md](./webhook-signing.md).

## Credenciais

| Variável             | Onde definir          | Uso                          |
| -------------------- | --------------------- | ---------------------------- |
| `API_TOKEN`          | `infrastructure/.env` | Bearer nas chamadas HTTP     |
| `API_BASE_URL`       | `infrastructure/.env` | Base da API NestJS           |
| `N8N_ENCRYPTION_KEY` | `infrastructure/.env` | Criptografia credenciais n8n |
| `WEBHOOK_SECRET`     | `infrastructure/.env` | HMAC webhooks externos       |
| `N8N_SUBDOMAIN`      | `infrastructure/.env` | Host público + `WEBHOOK_URL` |

**VPS / Docker (obrigatório):**

- `API_BASE_URL=http://api:3000` — hostname do serviço Compose. **Não** use `http://127.0.0.1:9401` (o worker n8n não alcança a porta host → `ECONNREFUSED`).
- `N8N_API_TOKEN` do n8n **deve** ser idêntico ao da API e diferente do `API_TOKEN` de plataforma. Webhooks exigem assinatura HMAC do Chatwoot (`CHATWOOT_WEBHOOK_SECRET`). Após mudar o `.env`, recreate:  
  `docker compose … up -d --no-deps --force-recreate n8n n8n-worker`

Nunca commitar `.env` — usar `infrastructure/.env.example`.

## Smoke e operação

```bash
# Health n8n
curl -sf http://127.0.0.1:9404/healthz

# Webhook lead-inbound (espera {"ok":true,"workflow":"lead-inbound",…})
curl -sS -X POST "http://127.0.0.1:9404/webhook/lead-inbound" \
  -H "Content-Type: application/json" \
  -d '{"event":"message_created","account":{"id":1},"conversation":{"id":1},"sender":{"name":"Test","phone_number":"+550000"},"content":"oi"}'
```

Se HTTP 500: confira logs `inova-crm-n8n-worker` (token mismatch ou `API_BASE_URL` errado).

Export periódico: workflows já versionados no git; após edição no UI, re-exportar para `n8n/workflows/`.

## ADR

[003-n8n-orchestrator-boundary.md](./adr/003-n8n-orchestrator-boundary.md)

## Spec 059 — sem $env (2026-12-25)

Workflows versionados não leem mais `$env`: URL fixa, Bearer via credencial
Header Auth criada na UI (`CRM N8N Header Auth` = `Authorization: Bearer
<N8N_API_TOKEN>`; `CRM N8N Cron Header Auth` = `Bearer <N8N_CRON_API_TOKEN>`),
HMAC do Chatwoot verificado no backend (secret só na API). Ordem de ativação:
deploy da API → criar credenciais e importar os 4 workflows → testar
lead/sync/lgpd/sla → `CHATWOOT_HMAC_REQUIRED=true` e
`N8N_BLOCK_ENV_ACCESS_IN_NODE=true` no `.env`, recriar n8n+worker → PR
removendo token/secrets do ambiente do n8n no compose. Só então n8n 2.x.
