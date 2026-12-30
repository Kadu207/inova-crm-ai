# Project memory — memória permanente do agente de dev (Spec 075, frente C)

> Memória **durável e reaproveitável entre sessões/agentes** do conhecimento do
> projeto (decisões, convenções, invariantes). Leia antes de qualquer tarefa
> (AGENTS.md) e **atualize ao fim de uma tarefa** que tome uma decisão durável.
> É dado de projeto — não cola segredo aqui (use o cofre). Isto complementa, não
> substitui, [`constitution.md`](./constitution.md) e [`baseline.md`](./baseline.md).

## Como a "memória permanente" vive em 3 camadas (Spec 075)

1. **Agente de dev (este arquivo).** Conhecimento do projeto para os agentes de IA
   que trabalham no código. Markdown versionado; opcionalmente indexado por um
   sistema de memória local (ex.: claude-mem) no ambiente do desenvolvedor.
2. **Produto / IA do CRM.** Tabelas `ai_memory_items` + `ai_memory_access_log`
   (módulo `backend/src/ai-memory`, Spec 075): memória por tenant/sujeito que a IA
   do CRM recupera. RLS, idempotente por `dedupeKey`, esquecível (LGPD).
3. **Histórico omnichannel.** `conversations`/`conversation_messages` retidos +
   resumos (`SUMMARY`, retenção b3 de 12 meses) indexados (frente B, Fatia 2).

## Invariantes de arquitetura (não quebrar)

- **Tenant-first + RLS** em toda tabela nova, na MESMA migration: `ENABLE`+`FORCE
ROW LEVEL SECURITY`, policy `tenant_isolation` (USING+WITH CHECK em
  `app.tenant_id`), grants mínimos a `crm_app` (NOSUPERUSER/NOBYPASSRLS). Migration
  roda como dono; app como `crm_app`. Padrão: specs 041/051/075.
- **Backend é a fonte da regra.** Permissão/valor/saldo/ranqueamento só no backend;
  frontend apresenta; IA/n8n via HTTP, nunca tocam DB/MinIO/Rabbit direto.
- **Idempotência por desenho.** Núcleo spec 061 (`IdempotencyService.executeCreate`,
  `withTenant`); ou chave natural (`dedupeKey` na memória).
- **Dinheiro sem float:** `Decimal(15,2)`.
- **Toda rota autenticada declara `@Roles`** (nasce fechada; spec 048).
- **Auditoria em toda escrita** (interceptor global); leituras sensíveis (memória)
  têm trilha própria (`ai_memory_access_log`) para LGPD.
- **EDD honesto:** só declarar validado com evidência e seu alcance. Migration
  aplicada + RLS real só validam com Postgres (ambiente do Carlos/CI), não no
  worktree de dev sem banco.

## Convenções de código

- Prisma client gerado em `backend/src/generated/prisma` (import `.../generated/prisma/client`).
  Regenerar com `node backend/scripts/prisma-generate.mjs` (usa DATABASE_URL dummy).
- Migrations manuais idempotentes (DO/IF NOT EXISTS) + `prisma migrate resolve --applied`
  em produção (tabelas do dono `inova`; `crm_app` sem DDL — baseline).
- Busca textual: GIN `to_tsvector('portuguese', …)` + `plainto_tsquery` (spec 031).
- Monorepo npm workspaces; pre-commit lefthook roda format-check + lint + gate-foundation
  (GATE_PASS obrigatório). `pnpm-*` na raiz são lixo de ferramenta — não commitar.

## Decisões duráveis recentes

- **Financeiro (Spec 071):** frente separada, **não** incluída na Spec 075.
- **Spec 075 — memória permanente:** Fatia 1 = backbone da memória da IA (este
  módulo) + esta memória de dev + documentação. **Fatia 2 (2026-12-29):** ingestão
  automática de resumo por conversa resolvida (`ConversationMemoryService`,
  motor determinístico, `dedupeKey=conversation:<id>:summary`, `expiresAt` +12 meses (b3), guard
  de obsolescência), cron `crm:cron:memory-ingest` em `PlatformJobsService`, retenção
  b3 travada por teste (purge apaga memória expirada e access_log >12 meses)
  e `forget` amarrado ao expurgo LGPD na mesma tx (`AiMemoryService.forgetSubjectsInTx`;
  purge reporta `aiMemoriesForgotten`). Sem tabela nova. **Fatia 3 (2026-12-29):**
  busca semântica por embeddings **desligada por default** — porta `EmbeddingProvider`
  (`backend/src/ai-memory/embeddings/`), `DisabledEmbeddingProvider` default e
  `AiServicesEmbeddingProvider` (HTTP, liga com `AI_EMBEDDINGS_URL`, degrada p/ `null`);
  `embedding` segue `jsonb` (SEM migração nova, SEM pgvector obrigatório); cosseno em TS
  sobre pool ACTIVE por tenant/escopo (`AI_MEMORY_SEMANTIC_POOL`, default 200); `upsert`
  grava vetor fora da tx quando a porta está ativa; `searchItems` reclassifica por
  cosseno×importância×recência com fallback textual (FTS) honesto. Contrato
  `POST /v1/embeddings {tenant_id,input}→{embedding,model}` fica no ambiente do Carlos;
  pgvector/ANN = otimização opcional (apêndice). **Fatia 4 (2026-12-29):** injeção do
  contexto de memória no fluxo de IA do backend — `AiAgentsService` (Spec 039) recebe
  `AiMemoryService` `@Optional()` e, antes de persistir o run, recupera top-K via
  `AiMemoryService.context` nos escopos TENANT + CONVERSATION (quando há `conversationId`),
  priorizado pelo texto do run, teto `AI_AGENT_MEMORY_LIMIT` (default 5). A memória NÃO
  entra no `content` enviável (guardas de preço/segredo intactas); vai como contexto
  estruturado (`memory[]` no resultado + `metadata.memoryContext`:
  `id/scope/kind/title/importance`, sem conteúdo cru). Degrada honesto (sem serviço/erro/
  vazio → run igual); idempotência intacta (memória fora do fingerprint, replay
  reconstrói de `metadata.memoryContext`). `AiAgentsModule` importa `AiMemoryModule`. Sem
  migração, sem mudança em `ai-services` (motor é determinístico; LLM real = ambiente do
  Carlos, consumindo `GET /ai-memory/context`). **Fatia 5 (2026-12-29):** backfill de
  embeddings — reprocessa o acervo antigo (criado com a porta desligada ou com modelo
  anterior) que sem vetor afunda na busca semântica (sim -1). `AiMemoryService
.backfillEmbeddings(tenantId,{max},actor)` e `.backfillAllTenants({max})`: candidatos
  por `status<>FORGOTTEN` + `embeddingModel` nulo/≠ modelo atual (filtra pelo escalar,
  não pelo jsonb); vetor gerado FORA da tx, cada escrita sob RLS (`withTenant`) p/ rodar
  também no cron; bounded por `max` (`AI_MEMORY_BACKFILL_MAX`, default 200, teto 2000),
  retorna `remaining`; no-op honesto `{enabled:false}` com a porta desligada; degrada por
  item (`failed`, segue sem vetor). Superfícies: `POST /ai-memory/backfill-embeddings`
  (`@Roles(ADMIN)`, auditado `BACKFILL`) + cron `crm:cron:memory-backfill`
  (`CRON_MEMORY_BACKFILL_EXPR`, default `45 * * * *`, no-op quando desligado). Nunca
  reembeda FORGOTTEN (LGPD). Sem migração. **Spec 075 completa (fatias 1–5).**
- **Spec 075 — validação de entrega para o MUSE (2026-12-29):** o gate completo revelou
  que o `AiMemoryController` (novo na 075) não estava registrado no teste de acesso
  spec-050 (`auth/support-access-denied.spec.ts`). **Corrigido** (commit `3097229`):
  leitura de `ai-memory` restrita a ADMIN/MANAGER (SUPPORT **negado** — PII multi-titular
  fora do app do técnico; nenhum consumidor SUPPORT-facing usa a rota), controller
  registrado no teste. Bloqueios do gate completo que **não são da 075** (dono): 5
  `Finance*Controller` (Spec 071) nunca registrados nesse mesmo teste;
  `calendar/field-photo-upload.spec.ts:454` erro de tipo pré-existente; bcrypt binário
  nativo (resolvido com `npm rebuild bcrypt`); e2e Playwright (lockfiles); npm-audit
  waived. Entrega empurrada para `origin` (GitHub) e `gitlab`; docs em
  `specs/075-memoria-permanente/` (+ `guia-integracao-muse.md`, `relatorio-validacao-075.md`
  - docx/pdf). **Deploy deixado para o MUSE** (gate completo vermelho por itens não-075;
    migration/RLS só validam em Postgres real).

## Como atualizar

Ao fim de uma tarefa com decisão durável: acrescente um item em "Decisões duráveis
recentes" (data + 1–2 linhas), ou ajuste uma convenção/invariante. Mantenha curto;
o detalhe mora na spec correspondente em `specs/NNN-*`.

## Correção Spec 075 (2026-12-30)

- Separada do PR #98 e renumerada (072 na main é proposta-dados-cliente); financeiro
  fora. FORGOTTEN terminal em toda escrita; forget/export/purge alcançam resumos
  CONVERSATION do titular e cópias em `aiSuggestion.metadata.memoryContext`;
  retenção b3 de 12 meses (sem ilimitada p/ dado pessoal); título/injeção só
  ADMIN/MANAGER; sanitizador reforçado; kill-switch `AI_MEMORY_ENABLED`
  (default ligado; `false` desliga só a memória, nunca `CRON_ENABLED=false`).
