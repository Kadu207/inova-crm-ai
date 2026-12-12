# Histórico de versões — Inova CRM AI

**Produto:** Inova CRM AI  
**Versão atual do sistema:** **1.1.5** · imagem prod **`35dc65b4cf55`** (2026-12-12)  
**Plano Mestre:** 1.2  
**Fonte de verdade operacional:** [`.specify/memory/baseline.md`](../.specify/memory/baseline.md)

Convenção SemVer do produto:

| Parte     | Significado                                                      |
| --------- | ---------------------------------------------------------------- |
| **MAJOR** | Corte de plataforma (ex.: Fases 0–7 fechadas + produção estável) |
| **MINOR** | Onda Spec Kit / capacidade comercial relevante                   |
| **PATCH** | Fix, docs, ops, hardening sem feature nova                       |

---

## Linha do tempo (resumo)

```
2026-07-14  v0.1.x  Fundação + ADRs + Plano Mestre 1.1
     │
     ├─ Fases 1–3   Infra · Chatwoot · n8n
     ├─ Fases 4–6   CRM MVP · Financeiro · IA
     ├─ Fase 7      SaaS / deploy / backup
     │
2026-07-20  v0.9.x  Atendimento + Evolution WhatsApp (Meta BLOCKED)
     │
2026-07-23  v0.9→1  Specs 019–025 (paridade Zoho onda 1)
     │
2026-07-26  v1.0.0  CI images + swap + Gate PASS · baseline alinhada
     │
2026-07-26  v1.1.0  Spec 026 Zoho Blueprint/COQL
2026-08-03  v1.1.1  Spec 028 Relatórios comerciais
2026-09-21  v1.1.2  Brand favicon/PWA + ops Evolution/n8n
2026-09-22  v1.1.2  Audit F-01..F-10 em prod + WA reconnect
2026-09-29  v1.1.3  Spec 031 FTS + idempotência + retry
2026-10-27  v1.1.4  Spec 032 Telegram via Chatwoot
2026-11-17  v1.1.5  Spec 033 mensagens omnichannel
2026-11-18  v1.1.5  Spec 034 agent-assist + playbook WA/TG
2026-11-26  v1.1.5  Specs 035–037 agenda, canais, OAuth calendário
2026-12-12  v1.1.5  Financeiro de serviços, catálogo do site, login sem demo  ← PROD `35dc65b4cf55`
depois      v1.2.0  Spec 027 Meta Cloud API (WABA) ← FILA (BLOCKED)
```

---

## Changelog

### [1.1.5] — 2026-11-17 / 2026-11-18 — Spec 033 mensagens omnichannel + Chatwoot v4.19.1

- Tabela `conversation_messages` (tenant + RLS) com idempotência por `chatwoot_message_id`
- `POST /leads/inbound` persiste cada mensagem WhatsApp/Telegram, publica `conversation.message.received|sent`
- Corpo deixa de ir para `leads.notes` (ponteiro curto)
- `/atendimento`: filtro Todos/WhatsApp/Telegram + fio com selo de origem
- n8n `lead-inbound` encaminha `messageId`, `messageType`, `contentType`, `sentAt`, anexos
- Chatwoot CRM pin: `v4.8.0` → **`v4.19.1`** (compose default + docs; upgrade VPS: pull + `db:chatwoot_prepare`)
- Prod: load CI `f29f082b12c2` · migrate `conversation_messages` OK · inbox TG id=3 `@InovaCRMAtendimentoBot` · WA Evolution **open**
- Ops 2026-11-18: `Channel::Api` → label CRM `whatsapp`; remap residual `api`→`whatsapp`; inbox_members WA/TG; guia [`operations/omnichannel-atendimento.md`](./operations/omnichannel-atendimento.md)
- Gate PASS: `2026-11-17T17-59-58-044Z`

### [1.1.4] — 2026-10-27 — Spec 032 Telegram via Chatwoot

- Canal Telegram entra só pelo inbox nativo do Chatwoot (`Channel::Telegram`); o CRM não chama a Bot API
- Contato guarda `telegram_external_id` separado de `whatsapp_external_id`; conversa grava `channel=telegram`
- `/atendimento` mostra o rótulo Telegram e `@username` quando existir
- n8n `lead-inbound` e `sync-conversation` encaminham `channel` e `senderIdentifier`
- Gate PASS: `2026-10-27T03-47-39-321Z` · runbook [`chatwoot-telegram-setup.md`](./chatwoot-telegram-setup.md)
- Prod: load CI `cf8a42e175c8` (run `40446671776`) + migrate `20261027033000_contact_telegram_identity` **OK** (SQL como `inova`; `crm_app` não é owner)
- n8n `lead-inbound` / `sync-conversation` atualizados in-place e reiniciados; inbox do bot continua passo humano

### [1.1.3] — 2026-09-29 — Spec 031 FTS / idempotência / retry

- Listagens `?q=` com Postgres full-text search (`plainto_tsquery` + GIN) — sem `LIKE '%q%'`
- Idempotência de eventos: Redis claim `POST /api/v1/platform/idempotency/claim` (+ release em falha)
- Workers: retry com backoff (`x-retry`, máx. 5); ApiClient retry 5xx/429
- Outbox unique `(tenant_id, idempotency_key)`; FilterEngine escapa wildcards em `contains`
- Commit `0a52666` · gate `2026-09-30T02-32-29-884Z` · doc [`architecture/spec-031-fts-idempotency-retry.md`](./architecture/spec-031-fts-idempotency-retry.md)
- Ops VPS: load CI `0a5266634480` (run `36661857102`) + migrate `20260930010000_fts_idempotency` **OK** (2026-09-30); Evolution `crm-whatsapp` **open** (2026-09-29)

### [1.1.2] — 2026-09-21 / 2026-09-22 — Brand assets + ops WhatsApp + audit remediação

- Favicon / apple-touch / PWA icons (chama Inova) + `BrandLogo` com mark
- Docs: `docs/design/brand-assets.md`; n8n `API_BASE_URL=http://api:3000`; Evolution QR preto + pair-by-number
- Ops VPS: Evolution `crm-whatsapp` **open** (reconnect 2026-09-22); sync `API_TOKEN` n8n↔API
- Security: remediação F-01..F-10 (`3d2145c`) loaded; prod images SHA `42048a5842e9`; F-06 humano ainda aberto
- SSH canônico VPS: **`:65025`** (`docs/operations/vps-ssh.md`)

### [1.1.1] — 2026-08-03 — Spec 028 Relatórios comerciais / funil

- API `GET /api/v1/reports/{pipeline,lead-conversion,revenue,sla}` + export CSV
- UI `/relatorios` com período, 4 cards e download CSV
- Docs: `docs/architecture/spec-028-commercial-reports.md`, OpenAPI módulos
- Gate PASS: `reports/quality-gate/2026-08-03T01-57-06-714Z.md`
- Nota: 1.1.1 (patch) enquanto Spec 027 Meta reserva **1.2.0**

### [1.1.0] — 2026-07-26 — Spec 026 Zoho Blueprint / filtros / COQL

- Blueprint light (`blueprint_transitions`) opt-in no move de oportunidades
- FilterEngine + `POST /leads|contacts|opportunities/search`
- COQL read-only `POST /coql/query` (AST → Prisma, sem SQL livre)
- UI: Configurações Blueprint + painel filtro avançado (Leads/Oportunidades)
- Docs: `docs/architecture/spec-026-query-blueprint.md`, RN-OPP-BP-01

### [1.0.0] — 2026-07-26 — Release de plataforma

**Status:** atual · Gate PASS (`reports/quality-gate/2026-07-26T02-01-09-701Z-ci-images-swap.md`)

- Fases **0–7 + Delivery** encerradas (não há Fase 8 numerada).
- Deploy API/FE via GitHub Actions → artifact → `load-ci-images-vps.sh` (sem build na VPS).
- Swap `/swapfile-inova` (4G) ativo.
- Produto Specs **019–025** + Admin SaaS + Bulk UI + RAM guard — DONE.
- Plano Mestre / roadmap / README alinhados ao baseline (v1.2 docs).

### [0.9.0] — 2026-07-20 … 2026-07-24 — Atendimento, ops e paridade Zoho 1

| Spec / entrega | Resumo                                        |
| -------------- | --------------------------------------------- |
| 006            | Atendimento CRM (conversas enriquecidas, SLA) |
| 007            | Ops hardening (backup, Meta BLOCKED docs)     |
| 008–009        | Ember Studio rollout                          |
| 010            | Lead detail + funil DnD                       |
| 011            | Dashboard activity                            |
| 012            | Empresas / contatos create                    |
| 013            | CodeRabbit + security layers                  |
| 014            | Catálogo produtos/serviços/tarefas create     |
| 015            | Entity edit PATCH                             |
| 016            | Oportunidades CRUD                            |
| 017            | Delete confirm                                |
| 018            | Soft-delete + LGPD purge                      |
| **019**        | Nest cron nativo (SLA + LGPD)                 |
| **020**        | Campos de sistema (createdBy/updatedBy/owner) |
| **021**        | Related lists                                 |
| **022**        | Webhooks outbound HMAC                        |
| **023**        | Filtros / paginação                           |
| **024**        | Bulk export/import                            |
| **025**        | Custom fields JSONB                           |
| ADR 005        | WhatsApp Evolution transitório                |

### [0.8.0] — Fase 7 — SaaS e produção

Deploy Hetzner, Cloudflare Tunnel, backups, runbooks, multi-tenant SaaS packing, observabilidade base.

### [0.7.0] — Fase 6 — IA

FastAPI (`ai-services`), agentes (qualifier, summarizer, followup, SLA alerts), RAG stub por tenant, toolbelt Nest.

### [0.6.0] — Fase 5 — Financeiro

Propostas, contratos, cobrança, eventos `invoice.*` (Spec `005-financeiro`).

### [0.5.0] — Fase 4 — CRM MVP

NestJS + Prisma tenant-first + RLS, Next.js módulos core, OpenAPI, workers RabbitMQ (Spec `004-crm-mvp`).

### [0.4.0] — Fase 3 — n8n

Instância dedicada, fila Redis, workflows orquestração → API (boundary ADR 003).

### [0.3.0] — Fase 2 — Chatwoot

Instância dedicada `chat-crm`, webhooks HMAC, mapeamento account ↔ tenant.

### [0.2.0] — Fase 1 — Infraestrutura

Docker Compose: PostgreSQL, Redis, RabbitMQ, MinIO, scripts `check-ports` / quality-gate, bloco **9400–9419**.

### [0.1.0] — 2026-07-14 — Fase 0 — Fundação

Spec Kit (`.specify/`), constitution, regras Cursor, ADRs 001–004, docs corporativos skeleton, Plano Mestre **1.1**, design tokens Inova.

---

## Próximas versões (planejado)

### [1.1.0] — Spec 026 — Zoho Blueprint / filtros avançados / COQL

**DONE** — ver changelog acima.

### [1.2.0] — Spec 027 — Meta Cloud API (WABA)

- Cutover Evolution → WhatsApp Oficial no Chatwoot.
- **Pré-requisito:** credenciais WABA (App Meta, Phone Number ID, token).
- Ver [`specs/027-meta-cloud-api-waba/`](../specs/027-meta-cloud-api-waba/).

---

## Referências

- [Plano Mestre](../Plano_Mestre_Inova_CRM_AI.md)
- [Roadmap](./roadmap.md)
- [Baseline](../.specify/memory/baseline.md)
- [CI docker images](./operations/ci-docker-images.md)
- [WhatsApp setup](./chatwoot-whatsapp-setup.md)
