# Spec 075 — Modelo de dados (Fatia 1)

> **Correção Spec 075 (2026-12-30, separada do PR #98):** retenção segue a decisão
> b3 — **12 meses** para memória de lead/conversa/contato/empresa/usuário (e TENANT
> com PII), access_log 12 meses, **sem retenção ilimitada** de dado pessoal (única
> exceção: TENANT `pii=false` explícito e tombstones FORGOTTEN sem conteúdo).
> FORGOTTEN é terminal; forget/export/purge alcançam resumos CONVERSATION do titular
> e cópias em `aiSuggestion.metadata.memoryContext`; título/injeção só p/
> ADMIN/MANAGER; kill-switch próprio `AI_MEMORY_ENABLED` (default ligado;
> `false` desliga só a memória — nunca `CRON_ENABLED=false`). Onde o texto abaixo
> disser "infinita/ilimitada/permanente/`expiresAt=null`", vale esta correção.

Aditivo. 2 tabelas novas + 3 enums. RLS desde o nascimento (mesma migration).
IDs `cuid()` (convenção dominante do schema). Sem FK para `contacts`/`companies`/
`leads`/`conversations`/`users` no `subject_id` (é polimórfico por `scope`;
validado no serviço e isolado por RLS), seguindo o mesmo critério do financeiro.

## Enums

- `MemoryScope`: `TENANT | USER | CONTACT | COMPANY | LEAD | CONVERSATION`
- `MemoryKind`: `FACT | PREFERENCE | SUMMARY | EVENT | ENTITY | INSIGHT`
- `MemoryStatus`: `ACTIVE | ARCHIVED | FORGOTTEN`

## `ai_memory_items` — memória durável

| Coluna                  | Tipo                          | Nota                                                                     |
| ----------------------- | ----------------------------- | ------------------------------------------------------------------------ |
| id                      | TEXT PK (cuid)                |                                                                          |
| tenant_id               | TEXT                          | RLS                                                                      |
| scope                   | `MemoryScope`                 | sobre o quê                                                              |
| subject_id              | TEXT?                         | id do sujeito (null p/ TENANT); polimórfico, validado no serviço         |
| kind                    | `MemoryKind`                  |                                                                          |
| title                   | TEXT?                         |                                                                          |
| content                 | TEXT                          | texto da memória (sanitizado; sem segredo)                               |
| importance              | INT default 0                 | 0–100, ranqueamento                                                      |
| occurrences             | INT default 1                 | reforço (upsert incrementa)                                              |
| last_reinforced_at      | TIMESTAMP?                    |                                                                          |
| pii                     | BOOLEAN default true          | memória de pessoa = dado pessoal (LGPD)                                  |
| status                  | `MemoryStatus` default ACTIVE | FORGOTTEN = tombstone sem conteúdo                                       |
| source_type             | TEXT?                         | CONVERSATION/AI_SUGGESTION/MANUAL/SYSTEM/IMPORT                          |
| source_id               | TEXT?                         | id da origem                                                             |
| dedupe_key              | TEXT?                         | upsert idempotente → `@@unique([tenantId, dedupeKey])`                   |
| expires_at              | TIMESTAMP?                    | default +12 meses p/ dado pessoal (b3); null só TENANT sem PII/tombstone |
| embedding               | Json?                         | placeholder vetorial (null até Fatia 3; pgvector no ambiente)            |
| embedding_model         | TEXT?                         |                                                                          |
| created_by_id           | TEXT?                         | ator                                                                     |
| created_at / updated_at |                               |                                                                          |

Índices: `(tenant_id)`, `(tenant_id, scope, subject_id)`, `(tenant_id, kind)`,
`(tenant_id, status)`, `@@unique(tenant_id, dedupe_key)`, e **GIN FTS**
`to_tsvector('portuguese', coalesce(title,'') || ' ' || content)` (reuso spec 031).

## `ai_memory_access_log` — trilha de leitura/esquecimento (LGPD)

| Coluna       | Tipo           | Nota                                                  |
| ------------ | -------------- | ----------------------------------------------------- |
| id           | TEXT PK (cuid) |                                                       |
| tenant_id    | TEXT           | RLS                                                   |
| actor_id     | TEXT?          | quem acessou                                          |
| action       | TEXT           | READ / SEARCH / CONTEXT / EXPORT / FORGET / REINFORCE |
| scope        | `MemoryScope`? | alvo                                                  |
| subject_id   | TEXT?          | titular                                               |
| query        | TEXT?          | termo de busca (sanitizado)                           |
| result_count | INT?           |                                                       |
| created_at   | TIMESTAMP      |                                                       |

Índices: `(tenant_id)`, `(tenant_id, action, created_at)`, `(tenant_id, subject_id)`.

## RLS (mesmo padrão das specs 041/051)

Para cada tabela, na mesma migration: `ENABLE` + `FORCE ROW LEVEL SECURITY`,
`CREATE POLICY tenant_isolation ... USING/WITH CHECK (tenant_id =
NULLIF(current_setting('app.tenant_id', true), ''))`, e
`GRANT SELECT, INSERT, UPDATE, DELETE ... TO crm_app` (papel restrito,
NOSUPERUSER/NOBYPASSRLS). Migration roda como dono; app como `crm_app`.

## Idempotência e auditoria

- Criação via `IdempotencyService.executeCreate` (spec 061); `dedupe_key` entra no
  fingerprint e no unique — reenvio não duplica, reforço incrementa `occurrences`.
- Escrita auditada pelo interceptor global; leitura/forget em `ai_memory_access_log`.

## LGPD

`forgetSubject(scope, subjectId)` marca `FORGOTTEN` e zera `content/title/embedding`
dos itens do titular (mantém o tombstone para auditoria), registrando `FORGET`.
Pronto para o job de purge (spec 018) chamar — fiação na Fatia 2.
