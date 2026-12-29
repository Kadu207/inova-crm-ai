# Spec 072 — Fatia 5 (tarefas): backfill de embeddings

Escopo: **commit na branch, sem push**. Método: SDD + TDD + EDD. Backend é a fonte da
regra; nada muda em `ai-services`; **sem migração nova** (reusa `embedding`/
`embeddingModel` da Fatia 3).

## Objetivo

Fechar a lacuna apontada na revisão da Fatia 3: **ligar a porta de embeddings não
re-embeda o acervo antigo.** Memórias criadas com a porta desligada (o default) ficam
sem vetor e afundam na busca semântica (similaridade -1) até o próximo `upsert`. O
backfill reprocessa esse acervo — manualmente (comando admin) e sozinho (cron).

## Decisões de arquitetura

1. **Candidatos por `embeddingModel`.** `status <> FORGOTTEN` (ACTIVE/ARCHIVED; nunca
   FORGOTTEN — LGPD, e já sem conteúdo) com `embeddingModel` nulo **ou** diferente do
   modelo atual (cobre troca de modelo). Filtra pelo escalar `embeddingModel`, não pelo
   jsonb `embedding` — o `upsert` grava os dois juntos, então o rótulo é o sinal fiel.
2. **Idempotente + RLS + fora da tx.** Só toca o que falta; o vetor é gerado **fora** da
   transação (HTTP) e cada escrita roda sob **RLS (GUC)** via `withTenant` — funciona na
   request (endpoint) e no cron (sem request). Bounded por `max` (default 200, teto
   2000); retorna `remaining` para re-executar até zerar.
3. **No-op honesto.** Porta desligada (default em prod) → `{ enabled: false, … }` sem
   tocar banco nem `ai-services`. Produção não muda até o Carlos ligar embeddings.
4. **Duas superfícies.** (a) `POST /ai-memory/backfill-embeddings` (`@Roles(ADMIN)`, por
   tenant, body opcional `{ max }`), auditado como acesso `BACKFILL`. (b) Cron
   `memory-backfill` (`CRON_MEMORY_BACKFILL_EXPR`, default `45 * * * *`) →
   `backfillAllTenants`, lock Redis próprio, no-op quando desligado.
5. **Degradação por item.** Provedor falha/timeout num item → conta em `failed` e segue
   sem vetor (não regride, não trava a varredura); o próximo backfill tenta de novo.

## Tarefas

- [ ] `AiMemoryService.backfillEmbeddings(tenantId, { max }, actorId)` → `BackfillResult`
      (`enabled/scanned/embedded/failed/remaining`). `backfillWhere` monta os candidatos.
- [ ] `AiMemoryService.backfillAllTenants({ max })` → agrega por tenant (`+ tenants`);
      no-op quando desligado; um tenant com erro não derruba os demais (log `warn`).
- [ ] Ação de acesso `'BACKFILL'` no union `AccessAction`; `logAccess` registra.
- [ ] Endpoint admin `POST ai-memory/backfill-embeddings` + `BackfillEmbeddingsDto`
      (`max?` 1–2000).
- [ ] Cron `runEmbeddingsBackfill` em `PlatformJobsService` (lock `crm:cron:memory-backfill`,
      TTL 50min, gate `CRON_ENABLED`); `PlatformJobsModule` já importa `AiMemoryModule`.
- [ ] Envs documentadas na doc da feature: `AI_MEMORY_BACKFILL_MAX` (default 200),
      `CRON_MEMORY_BACKFILL_EXPR` (default `45 * * * *`).

## Testes (TDD)

- [ ] Porta desligada (default) → no-op honesto `{ enabled:false, … }`, sem tocar banco.
- [ ] Porta ativa → gera e grava `embedding`/`embeddingModel` dos itens sem vetor;
      `remaining` vem do `count`; auditado `BACKFILL`; leitura/escrita/contagem sob
      `withTenant`.
- [ ] Embedding indisponível num item → `failed++`, **não** grava.
- [ ] Respeita o teto `max` por execução (`take`).
- [ ] `backfillAllTenants`: desligado → no-op (`tenants:0`); ligado → itera e agrega.
- [ ] Cron: chama `backfillAllTenants` com lock; **skip** sem lock; **no-op** com
      `CRON_ENABLED=false`.

## Fora do escopo (ambiente do Carlos / próximas fatias)

- Endpoint real de embeddings em `ai-services` e **qualidade semântica** real.
- pgvector/ANN como otimização de escala (apêndice da Fatia 3).
- push/PR/deploy.

## Honestidade (EDD)

Valida-se o consumidor (no-op desligado, gravação + `remaining`, `failed` na
indisponibilidade, varredura multi-tenant) e o cron (lock/skip/no-op) com provider fake.
A **qualidade do vetor** depende do modelo em `ai-services`, habilitado no ambiente do
Carlos/CI.
