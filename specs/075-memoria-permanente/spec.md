# Spec 075 — Memória permanente do CRM (retenção b3: 12 meses)

> **Correção Spec 075 (2026-12-30, separada do PR #98):** retenção segue a decisão
> b3 — **12 meses** para memória de lead/conversa/contato/empresa/usuário (e TENANT
> com PII), access_log 12 meses, **sem retenção ilimitada** de dado pessoal (única
> exceção: TENANT `pii=false` explícito e tombstones FORGOTTEN sem conteúdo).
> FORGOTTEN é terminal; forget/export/purge alcançam resumos CONVERSATION do titular
> e cópias em `aiSuggestion.metadata.memoryContext`; título/injeção só p/
> ADMIN/MANAGER; kill-switch próprio `AI_MEMORY_ENABLED` (default ligado;
> `false` desliga só a memória — nunca `CRON_ENABLED=false`). Onde o texto abaixo
> disser "infinita/ilimitada/permanente/`expiresAt=null`", vale esta correção.

> Status: **Fatias 1–4 entregues** + **Fatia 5 implementada para revisão**
> (backfill de embeddings — reprocessa o acervo antigo sem vetor para a busca
> semântica também o alcançar; comando admin + cron de auto-recuperação, **no-op
> honesto** enquanto a porta de embeddings está desligada). A Fatia 4 fez a injeção
> do contexto de memória no fluxo de IA do backend — os agentes recuperam
> memória relevante e a anexam à sugestão como contexto para o humano, **sem** poluir
> o rascunho enviável, degradando honestamente quando não há memória). Detalhe em
> `tasks-fatia-2.md`, `tasks-fatia-3.md` e `tasks-fatia-4.md`.
> Método: SDD (Specify → Plan → Tasks → Implement + Gate → Delivery), TDD, EDD,
> backend como fonte única da regra, RLS desde o nascimento, idempotência por
> desenho, auditoria em toda escrita, **LGPD por desenho** (memória de pessoa é
> dado pessoal e precisa ser esquecível). Sem float (N/A aqui).

## 1. Contexto

CRM omnichannel multi-tenant em produção. Hoje a "memória" da IA é **efêmera**:

- `ai-services` (FastAPI) tem um RAG **in-memory** (`app/rag/in_memory.py`) que se
  perde a cada restart e um conjunto de agentes stub (qualify, suggest-reply,
  summarize, next-step, sla) sem persistência.
- `AiSuggestion` (spec 034) guarda sugestões por conversa, mas não há uma memória
  consolidada por cliente/empresa/usuário que a IA recupere entre conversas.
- O histórico omnichannel (`conversations`, `conversation_messages`) é retido, mas
  não há índice de longo prazo nem resumo pesquisável.

"Memória permanente" = dar ao CRM uma memória **durável, por tenant, com retenção b3 de 12 meses para dado pessoal,
recuperável e esquecível** que a IA use para "lembrar" indefinidamente — sem
quebrar nada em produção e sem a IA/n8n acessarem o banco direto (regra dura:
IA fala só via API/toolbelt; `ai-services` não toca DB).

## 2. Objetivo

As **três frentes** aprovadas por Carlos (2026-12-29):

- **A — Memória de longo prazo da IA do CRM:** armazenar fatos, preferências,
  resumos, eventos e entidades por tenant e por sujeito (cliente/empresa/lead/
  usuário/conversa); recuperar por filtro + busca textual (FTS) agora e semântica
  (embeddings) depois; injetar como contexto nas chamadas a `ai-services`.
- **B — Histórico omnichannel com retenção b3:** o histórico é resumido/indexado e a memória derivada expira em 12 meses; garantir que o histórico omnichannel
  não seja descartado e fique indexado para busca/recuperação de longo prazo
  (resumos com expiração de 12 meses + índice), respeitando LGPD.
- **C — Memória do agente de desenvolvimento:** memória persistente do conhecimento
  do projeto para os agentes de IA que trabalham no **código** (não é feature do
  CRM): índice de decisões/baseline reutilizável entre sessões.

## 3. Fora de escopo (desta spec / produto)

- Integração com provedor de embeddings/LLM real e `pgvector` como índice vetorial
  — fica **planejado** (Fatia 3) e roda no ambiente do Carlos/CI; o backbone já
  nasce com a coluna/contrato prontos, degradando para busca textual.
- Alterar o fluxo de ingestão de mensagens do Chatwoot ou a tabela
  `conversation_messages` (produção) — a Fatia 1 é **aditiva**.
- Decisão/automação que dispense revisão humana: a IA sugere, nunca decide.

## 4. Reuso (não reinventar)

| Reuso                                                                | Origem                   |
| -------------------------------------------------------------------- | ------------------------ |
| RLS (enable+force+policy+grants na mesma migration)                  | padrão specs 041/051/071 |
| Idempotência (`executeCreate`/`execute`, `withTenant`)               | spec 061                 |
| Auditoria de escrita (interceptor global)                            | spec 051/068             |
| Busca textual GIN `to_tsvector('portuguese', …)` + `plainto_tsquery` | spec 031                 |
| LGPD soft-delete/purge por titular                                   | spec 018                 |
| Contrato de IA por HTTP (sem DB na IA)                               | spec 039 / `ai-services` |
| Conversas/mensagens/sugestões como fonte de memória                  | specs 033/034            |

## 5. Papéis e permissões

Memória sobre pessoas é **dado pessoal** → acesso mínimo e auditado.

| Papel                      | Pode                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `ADMIN`/`SUPER_ADMIN`      | Tudo: criar/editar/arquivar, **esquecer (LGPD)**, exportar, ver auditoria de acesso                                 |
| `MANAGER`                  | Criar/editar/arquivar, ler/buscar, recuperar contexto; **não** esquece em lote nem exporta tudo sem ser por titular |
| `SUPPORT`                  | Ler/buscar/recuperar contexto do atendimento (para a IA assistir); não edita memória estrutural                     |
| `SALES`/`SUPPORT`/`VIEWER` | Sem acesso à memória e sem título via agentes (Spec 075)                                                            |
| `VIEWER`                   | Sem memória por default                                                                                             |

Toda rota declara papel explícito (nasce fechada). Decisão final no backend.
Leituras/buscas/esquecimentos são gravados em `ai_memory_access_log` (trilha LGPD),
pois o interceptor global só audita escrita.

## 6. Requisitos funcionais

- **RF-01 Item de memória.** `ai_memory_items` com `scope` (TENANT/USER/CONTACT/
  COMPANY/LEAD/CONVERSATION), `subjectId`, `kind` (FACT/PREFERENCE/SUMMARY/EVENT/
  ENTITY/INSIGHT), `title?`, `content`, `importance` (0–100), `source*`,
  `dedupeKey` (upsert idempotente), `status` (ACTIVE/ARCHIVED/FORGOTTEN), `pii`
  (default true), `occurrences`/`lastReinforcedAt` (reforço), `expiresAt?`
  (default 12 meses p/ dado pessoal; null só TENANT `pii=false`/tombstone), `embedding?`+`embeddingModel?`.
- **RF-02 Ingestão/derivação.** Criar memória manualmente ou a partir de fonte
  (conversa, `AiSuggestion` de `summarize`), idempotente por `dedupeKey`; reforço
  incrementa `occurrences` em vez de duplicar.
- **RF-03 Recuperação.** Filtro por scope/subject/kind/status + **busca textual**
  (FTS português) com ranqueamento por relevância×importância×recência.
  `GET /ai-memory/context` devolve top-K para injetar nas chamadas a `ai-services`.
  Busca semântica (embeddings) entra na Fatia 3 sem mudar o contrato.
- **RF-04 Retenção b3 (frente B).** Memória derivada expira em 12 meses (busca filtra expirados; purge apaga expirados e access_log >12 meses) + geração de resumos pesquisáveis. Fatia 1 entrega o
  armazenamento de resumo (SUMMARY) e o índice; a varredura/arquivamento do
  histórico antigo e o gatilho automático pós-conversa ficam na Fatia 2.
- **RF-05 Memória do agente de dev (frente C).** Índice de memória do projeto em
  `.specify/memory/project-memory.md` (decisões, baselines, convenções) + guia
  operacional; reaproveitável entre sessões/agentes. Não altera o CRM.
- **RF-06 LGPD.** `POST /ai-memory/forget` por titular (scope+subjectId): marca
  `FORGOTTEN`, zera `content/title/embedding` (mantém tombstone auditável). Método
  de serviço `forgetSubject()` pronto para o job de purge (spec 018) chamar —
  fiação no job fica na Fatia 2 (não tocar purge de produção agora). Export por
  titular disponível para ADMIN.

## 7. Requisitos não-funcionais

- **RNF-01 Tenant-first + RLS** desde o nascimento de cada tabela, mesma migration.
- **RNF-02 Backend fonte única.** Permissões, ranqueamento, dedupe, forget e
  limites só no backend; IA/n8n via HTTP, sem DB.
- **RNF-03 Idempotência** em toda criação sensível (`dedupeKey`).
- **RNF-04 Auditoria.** Escrita pelo interceptor global; leitura/forget em
  `ai_memory_access_log`.
- **RNF-05 Sem segredo na memória.** Sanitização reaproveitando guardrails/sanitizer
  (nunca gravar token/senha/chave).
- **RNF-06 Limites.** Tamanho de `content` limitado; top-K limitado; paginação.
- **RNF-07 Degradação honesta.** Sem embeddings/pgvector, a busca é textual; o
  sistema declara o alcance (não promete semântica onde não há).

## 8. Decisões tomadas (autonomia autorizada por Carlos, 2026-12-29)

1. Backbone **aditivo**: 2 tabelas novas (`ai_memory_items`, `ai_memory_access_log`),
   sem tocar `conversation_messages`/`ai_suggestions`.
2. Busca **textual (FTS pt)** na Fatia 1; **semântica/pgvector** na Fatia 3 (coluna
   `embedding` já nasce como placeholder; sem dependência de extensão agora).
3. `expiresAt` default **12 meses** para dado pessoal (b3); explícito acima do teto é limitado no backend. Null só TENANT `pii=false` e tombstone FORGOTTEN.
4. Memória de pessoa é **PII por default** e **esquecível** (LGPD).
5. Permissões por **papel** (sem granular por usuário nesta spec; pode evoluir).

## 9. Plano em fatias (pequenas, revisáveis)

| Fatia        | Entrega                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Cria                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **1 (esta)** | Backbone memória IA (CRUD/upsert idempotente + busca FTS + contexto + LGPD forget + auditoria de acesso) + memória do agente de dev + documentação md/docx/pdf                                                                                                                                                                                                                                                                                                                                                                                          | `ai_memory_items`, `ai_memory_access_log`, enums; módulo `ai-memory`; `.specify/memory/project-memory.md`                       |
| **2**        | Ingestão automática: resumo pós-conversa (12 meses) (motor determinístico), varredura/índice do histórico (frente B, retenção b3 travada por teste), fiação do forget no purge LGPD (spec 018) — detalhe em `tasks-fatia-2.md`                                                                                                                                                                                                                                                                                                                          | `ConversationMemoryService`, cron `memory-ingest`, `forgetSubjectsInTx`; **sem tabela nova**                                    |
| 3            | Busca semântica: porta de embeddings (HTTP `ai-services`, **off por default**), reclassificação por cosseno no backend sobre `embedding` (jsonb), degradação honesta para textual — detalhe em `tasks-fatia-3.md`. pgvector/ANN = otimização de escala opcional (apêndice)                                                                                                                                                                                                                                                                              | `EmbeddingProvider` + util de cosseno; **sem migração** no pipeline; endpoint real de embeddings no ambiente do Carlos          |
| **4**        | Injeção de memória no fluxo de IA: `AiAgentsService` recupera top-K de memória (`AiMemoryService.context`, escopos TENANT + CONVERSATION, priorizado pelo contexto do run) e a anexa à sugestão como contexto estruturado para o humano aprovar — **sem** injetar no rascunho enviável (guardas de preço/segredo intactas). Degrada honesto quando não há memória. Detalhe em `tasks-fatia-4.md`. Consumo por um LLM real em `ai-services` via `GET /ai-memory/context` fica documentado como contrato                                                  | `AiMemoryModule` injetado em `AiAgentsModule`; sem migração; sem mudança em `ai-services`                                       |
| **5**        | Backfill de embeddings: reprocessa o acervo antigo (memórias criadas com a porta desligada ou com modelo anterior) que sem vetor afunda na busca semântica (similaridade -1). Comando admin `POST /ai-memory/backfill-embeddings` (por tenant, teto `max`, retorna `remaining`) + cron `memory-backfill` de auto-recuperação multi-tenant. **No-op honesto** enquanto a porta está desligada (não toca banco nem `ai-services`); idempotente (só itens sem vetor/modelo atual); vetor gerado fora da tx; escrita sob RLS. Detalhe em `tasks-fatia-5.md` | `backfillEmbeddings`/`backfillAllTenants` em `AiMemoryService`, endpoint admin, cron em `PlatformJobsService`; **sem migração** |

Cada fatia: TDD → EDD → Quality Gate PASS → Delivery. **Sem** merge/deploy/push
sem aprovação expressa do Carlos.

## 10. Aceite da Fatia 1

- [ ] Migration cria as 2 tabelas + enums com RLS ativa+forçada, policy
      `tenant_isolation`, grants mínimos a `crm_app`, aditiva (sem DROP/DELETE/ALTER
      em tabela existente).
- [ ] Módulo `ai-memory`: upsert idempotente, busca FTS, contexto top-K, forget LGPD,
      auditoria de acesso; toda rota com `@Roles`.
- [ ] Testes unitários (ranqueamento, dedupe/upsert, forget, sanitização) + teste de
      RLS cross-tenant **gated** (`RUN_RLS_INTEGRATION=1`).
- [ ] `prisma validate`/`generate`, `tsc`, `eslint`, `prettier`, `jest` do módulo
      verdes; Quality Gate PASS no pre-commit.
- [ ] Memória do agente de dev documentada em `.specify/memory/project-memory.md`.
- [ ] Documentação md/docx/pdf gerada (padrão da pasta MUSE).
- [ ] **Honestidade EDD:** migration aplicada e RLS real só validam no ambiente do
      Carlos/CI (sem Postgres neste worktree).

## 11. Fatia 2 — ingestão, retenção e forget (implementada para revisão)

Tarefas e aceite em `tasks-fatia-2.md`. Resumo das decisões:

- **Resumo pós-conversa (frente A).** `ConversationMemoryService` monta
  um `SUMMARY` determinístico por conversa `RESOLVED` e faz `upsert` idempotente
  (`dedupeKey = conversation:<id>:summary`, scope `CONVERSATION`, `expiresAt` = +12 meses).
  Motor determinístico — sem LLM, sem HTTP para `ai-services` (o backend segue a
  fonte da regra); o modelo real entra atrás desta política na Fatia 4. Guard de
  obsolescência evita inflar `occurrences` em varreduras repetidas.
- **Gatilho.** Cron `runConversationMemoryIngestion` em `PlatformJobsService`, lock
  Redis próprio, janela e limite por env — fora do caminho de request da conversa
  (sem latência/risco em produção; auto-recuperação na próxima varredura).
- **Retenção b3 (frente B).** O purge de soft-deleted não apaga `conversations`/
  `conversation_messages` fonte (política própria), mas a memória derivada expira em
  12 meses: busca/injeção filtram expirados e o purge LGPD apaga expirados e
  access_log >12 meses. Sem retenção ilimitada da memória.
- **Forget no purge LGPD (frente LGPD, spec 018).** `purgeExpired` coleta os ids de
  contact/lead/company a expurgar e esquece a memória deles **na mesma transação**
  (`AiMemoryService.forgetSubjectsInTx`), evitando órfãos; o resultado reporta
  `aiMemoriesForgotten`.

Correção de documentação: `MemoryKind` real é `FACT/PREFERENCE/SUMMARY/EVENT/ENTITY/
INSIGHT` (a `documentacao-memoria-permanente.md` da Fatia 1 descrevia valores
antigos e foi corrigida nesta fatia).

## 13. Fatia 3 — busca semântica por embeddings (implementada para revisão)

Tarefas e aceite em `tasks-fatia-3.md`. A feature nasce **desligada** (RNF-07:
degradação honesta) e só liga quando `AI_EMBEDDINGS_URL` aponta para um endpoint de
embeddings em `ai-services`. Resumo das decisões:

- **Porta de embeddings.** `EmbeddingProvider` com `DisabledEmbeddingProvider` default
  (retorna `null` → busca textual intacta) e `AiServicesEmbeddingProvider` (HTTP para
  `ai-services`, timeout curto, degrada para `null` em erro). Backend segue a fonte da
  regra; a IA fala por HTTP, sem DB.
- **Sem migração no pipeline / sem pgvector obrigatório.** `embedding` permanece
  `jsonb` (array de floats). A **reclassificação por cosseno** roda no backend sobre um
  pool ACTIVE por tenant/escopo (teto `AI_MEMORY_SEMANTIC_POOL`, default 200). Não há
  risco de quebrar deploy por extensão ausente. pgvector/ANN fica como otimização de
  escala opcional (apêndice, aplicável no ambiente do Carlos).
- **Armazenamento.** No `upsert`, com a porta ativa, grava embedding do `title+content`
  (sanitizado) em `embedding`/`embeddingModel`; porta falha → mantém o que havia.
- **Recuperação.** Com `q` e porta ativa, ordena por cosseno × importância × recência;
  sem porta/sem `q`, mantém exatamente o caminho textual atual.

**Contrato `ai-services` (a habilitar no ambiente do Carlos):** `POST /v1/embeddings`
(bearer AI token) com `{ "tenant_id", "input" }` → `{ "embedding": number[], "model" }`.
Enquanto não existir o modelo real, a porta fica desligada e a busca é textual.

**Honestidade (EDD):** aqui validam-se o consumidor, a degradação e a reclassificação
(com provider fake e `fetch` mockado). A **qualidade semântica real** depende do modelo
de embeddings em `ai-services`, habilitado no ambiente do Carlos/CI.

## 14. Fatia 4 — injeção do contexto de memória na IA (implementada para revisão)

Tarefas e aceite em `tasks-fatia-4.md`. Fecha a promessa da Frente A: a IA **recupera**
memória relevante e a usa como contexto. Decisões:

- **O backend é a IA hoje.** O motor que produz sugestões é determinístico e vive no
  backend (`AiAgentsService`, Spec 039) — o backend ainda não chama `ai-services`. A
  injeção acontece **onde a decisão é tomada**: no `AiAgentsService`, não num hop HTTP
  que ainda não existe. Mantém a regra no backend; nada muda em `ai-services`.
- **Recuperação.** Antes de persistir o run, o agente busca top-K via
  `AiMemoryService.context` (reaproveita FTS/semântica das fatias 1–3), nos escopos que
  o run conhece: **TENANT** (fatos/preferências do tenant) e **CONVERSATION** quando há
  `conversationId`. O próprio texto do run entra como `q` para priorizar. Teto
  `AI_AGENT_MEMORY_LIMIT` (default 5). Auditado como acesso `CONTEXT`.
- **Sem poluir o rascunho enviável.** A memória **não** é concatenada ao `content` que
  o humano envia — as guardas de preço/segredo continuam cobrindo só o rascunho. A
  memória recuperada é anexada como **contexto estruturado** (`memory[]` no resultado e
  `metadata.memoryContext` na sugestão: `id/scope/kind/title/importance`, sem conteúdo
  cru), para o humano ver "o que a IA lembrou" ao aprovar.
- **Degradação honesta.** Sem `AiMemoryModule` injetado, com erro na busca ou sem
  memória, o run segue **idêntico** ao de hoje (lista vazia). Idempotência intacta: a
  memória não entra no _fingerprint_; no replay, `memory` é reconstruído de
  `metadata.memoryContext`.

**Contrato para o futuro LLM em `ai-services`:** quando `ai-services` ganhar um modelo
real, ele consome a mesma memória por `GET /ai-memory/context?scope=…&subjectId=…&q=…`
(bearer), endpoint que já existe desde a Fatia 1. A injeção de hoje é a realização da
Frente A para o motor atual; o hop HTTP é aditivo.

**Honestidade (EDD):** valida-se que o agente recupera, anexa e **degrada** (com
`AiMemoryService` fake). Não se afirma "a IA raciocina sobre a memória": o motor é
determinístico; a memória é recuperada e **exibida** ao humano. Recuperação por um LLM
real é trabalho do ambiente do Carlos quando `ai-services` tiver o modelo.

## 15. Fatia 5 — backfill de embeddings (implementada para revisão)

Tarefas e aceite em `tasks-fatia-5.md`. Fecha a lacuna apontada na revisão da Fatia 3:
**ligar a porta de embeddings não re-embeda o acervo antigo.** Memórias criadas com a
porta desligada (o default) ficam sem vetor; na busca semântica elas recebem
similaridade **-1** e afundam (ainda ordenadas por importância/recência, nunca pior que
o textual) até o próximo `upsert`. O backfill reprocessa esse acervo. Decisões:

- **Candidatos.** `status <> FORGOTTEN` (ACTIVE/ARCHIVED; **nunca** FORGOTTEN — LGPD, e
  já sem conteúdo) com `embeddingModel` nulo **ou** diferente do modelo atual (cobre
  também uma futura troca de modelo). O filtro usa `embeddingModel` (escalar), não o
  `embedding` (jsonb) — `upsert` grava os dois juntos, então o rótulo do modelo é o sinal
  fiel de "tem vetor atual".
- **Idempotente e seguro.** Só toca o que falta; o vetor é gerado **fora** da transação
  (HTTP) e cada escrita roda sob **RLS (GUC)** — por isso funciona tanto na request
  (endpoint admin) quanto no cron (sem request). Bounded por `max` (default 200, teto
  2000); retorna `remaining` para o operador re-executar até zerar.
- **No-op honesto.** Com a porta desligada (default em produção), `backfillEmbeddings`
  retorna `{ enabled: false, … }` sem tocar banco nem `ai-services`. O comportamento de
  produção **não muda** até o Carlos ligar embeddings.
- **Duas superfícies.** (a) Comando admin `POST /ai-memory/backfill-embeddings`
  (`@Roles(ADMIN)`, por tenant, body opcional `{ max }`), auditado como acesso
  `BACKFILL`. (b) Cron `memory-backfill` (`CRON_MEMORY_BACKFILL_EXPR`, default `45 * * * *`)
  chamando `backfillAllTenants` — auto-recuperação multi-tenant, lock Redis próprio,
  no-op quando desligado; um tenant problemático não derruba os demais.
- **Degradação por item.** Se o provedor falhar/der timeout num item, ele conta em
  `failed` e **permanece sem vetor** (não regride, não trava a varredura); o próximo
  backfill tenta de novo.

**Honestidade (EDD):** valida-se (provider fake) o no-op desligado, a gravação do vetor

- contagem de `remaining`, o `failed` na indisponibilidade e a varredura multi-tenant;
  e o cron (lock/skip/no-op). O **endpoint real de embeddings** e a **qualidade semântica**
  seguem dependendo do modelo em `ai-services`, no ambiente do Carlos/CI.
