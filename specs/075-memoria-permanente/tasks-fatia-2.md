# Spec 075 — Fatia 2 — Tasks (ingestão + retenção + forget)

> Método: SDD → TDD → EDD → Quality Gate PASS → Delivery. Commit na branch (sem
> push), por decisão do Carlos (2026-12-29). **Sem tabela nova** — só serviço,
> cron e fiação; nada de migração.

## Objetivo da fatia

Operacionalizar as frentes **A** (resumo permanente pós-conversa) e **B** (retenção
b3 de 12 meses da memória derivada) e amarrar o **direito ao esquecimento** (LGPD) ao job de
expurgo existente (`src/lgpd`, spec 018), sem tocar o fluxo de mensagens de produção.

## Tarefas

- [x] **T1 — Resumo determinístico pós-conversa.** `ConversationMemoryService`
      (módulo `ai-memory`) monta um `SUMMARY` determinístico (período, canal,
      nº de mensagens in/out, trechos da primeira/última) e faz `upsert`
      idempotente (`dedupeKey = conversation:<id>:summary`, scope `CONVERSATION`,
      `subjectId=conversationId`, `sourceType=CONVERSATION`, `expiresAt` +12 meses).
      Motor determinístico (sem LLM); o modelo entra atrás desta política na Fatia 4.
- [x] **T2 — Guard de obsolescência (idempotência real).** Pula conversas cujo
      resumo já está atualizado (`item.updatedAt >= lastMessageAt`) → varreduras
      repetidas não inflam `occurrences`. Só reforça quando há atividade nova.
- [x] **T3 — Varredura por tenant + cron.** `ingestResolvedConversations(tenant)` e
      `ingestAllTenants()`; cron `runConversationMemoryIngestion` em
      `PlatformJobsService` com lock Redis (`crm:cron:memory-ingest`), expr
      `CRON_MEMORY_INGEST_EXPR` (default `30 * * * *`). Janela/limite por env
      (`MEMORY_INGEST_LOOKBACK_HOURS`=25, `MEMORY_INGEST_MAX_PER_TENANT`=200).
- [x] **T4 — Retenção b3 (frente B) travada por teste.** Confirmado que
      nada apaga `conversations`/`conversation_messages`. Teste-guarda garante que
      o purge LGPD **nunca** deleta conversa/mensagem. O índice `SUMMARY`
      permanente torna o histórico recuperável de forma barata.
- [x] **T5 — Forget no purge LGPD (spec 018).** `AiMemoryService.forgetSubjectsInTx`
      (tombstone em lote, mesma tx). `LgpdService.purgeExpired` coleta os ids de
      contact/lead/company que serão expurgados e esquece a memória deles **na mesma
      transação** (atômico). `LgpdPurgeResult.purged.aiMemoriesForgotten` reporta o total.
- [x] **T6 — Fiação de módulos.** `AiMemoryModule` exporta `ConversationMemoryService`;
      `LgpdModule` e `PlatformJobsModule` importam `AiMemoryModule`. Sem ciclo.
- [x] **T7 — Testes (TDD).** Unidade para resumo/ingestão (criação, sem mensagem,
      up-to-date, não encontrado, varredura), `forgetSubjectsInTx` (tombstone + no-op
      vazio), purge (coleta ids + forget + guarda de retenção) e cron (lock + chamada).

## Aceite da Fatia 2

- [ ] `ConversationMemoryService` gera `SUMMARY` permanente idempotente por conversa
      resolvida; re-sweep não duplica nem infla `occurrences`.
- [ ] Cron registrado com lock próprio; respeita `CRON_ENABLED` e janela/limite por env.
- [ ] Purge LGPD esquece memória de titular expurgado na mesma transação; conversa e
      mensagem fonte não são deletadas por este purge; a memória derivada expira em 12 meses (b3).
- [ ] `tsc`, `eslint`, `prettier`, `jest` do módulo verdes; Quality Gate PASS no pre-commit.
- [ ] **Honestidade EDD:** cron/RabbitMQ e o comportamento multi-tenant real só
      validam de ponta a ponta no ambiente do Carlos/CI (sem Postgres/scheduler aqui).

## Fora desta fatia (segue planejado)

- Gatilho por evento (`conversation.resolved`) em tempo quase-real via consumidor de
  worker — a varredura por cron já cobre o caso com auto-recuperação; o consumidor
  reaproveita `summarizeConversation` quando for ligado.
- Embeddings/pgvector (Fatia 3) e injeção do contexto nas chamadas de IA (Fatia 4).
