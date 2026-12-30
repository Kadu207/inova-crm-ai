# Guia de Integração — Spec 072 (Memória Permanente) → Inova CRM AI

**Versão:** 1.2 · **Data:** 2026-12-30 · **Branch:** `claude/objective-boyd-209316` · **Commit topo:** `34c8404`
**Para:** MUSE (integração no Inova CRM AI em produção)
**Natureza:** runbook operacional. Detalhe técnico/arquitetural em
[`documentacao-memoria-permanente.md`](documentacao-memoria-permanente.md). **Nenhum segredo** aqui.

> Este guia diz **o que fazer, em que ordem**, para integrar a Memória Permanente no
> CRM. É aditivo e seguro por padrão: nada do comportamento atual muda até os passos
> opcionais de embeddings serem ligados. Leia a seção 7 (segurança/default) antes de subir.

---

## 1. O que está sendo entregue

- **1 branch**, **9 commits da Spec 072** (fatias 1→5 + correção de acesso SUPPORT + fecho de
  bloqueios de gate não-072 + docs) **+ 1 merge de sincronização com a `main` atual**
  (`34c8404`), topo `34c8404`, publicada em `origin` (GitHub) e `gitlab`.
  **PR [#98](https://github.com/Kadu207/inova-crm-ai/pull/98)** aberto, com **CI 100% verde**
  (Quality Gate, Build api+frontend, Secret scan, CodeRabbit) e estado **CLEAN / MERGEABLE** —
  sem conflito, pronto para o MUSE integrar.
- **1 migration aditiva:** `backend/prisma/migrations/20261229120000_memoria_permanente/`
  — cria 2 tabelas (`ai_memory_items`, `ai_memory_access_log`) com **RLS desde o
  nascimento**, índice **GIN FTS** em português e grants mínimos ao papel `crm_app`.
- **Módulo backend `ai-memory`** (NestJS): serviço (fonte da regra), controller
  (rotas REST com `@Roles` explícitos), DTOs, sanitização de segredos, porta de
  embeddings (desligada por default), trilha de acesso (LGPD).
- **Ingestão automática** (`ConversationMemoryService`) + **3 crons** em
  `PlatformJobsService`: `memory-ingest` (resumo por conversa), `memory-backfill`
  (re-embeda acervo antigo). Todos com lock Redis próprio e gate `CRON_ENABLED`.
- **Injeção de contexto na IA** (`AiAgentsService`): recupera top-K de memória e anexa
  como contexto estruturado à sugestão, sem poluir o rascunho enviável.
- **Amarração LGPD:** `forget` do titular no mesmo expurgo da Spec 018.
- **Documentação** em `.md` (neste diretório), `.docx` e `.pdf`.

Fronteiras das 3 frentes (A: memória de longo prazo da IA; B: retenção ilimitada do
histórico; C: memória do agente de dev) estão na seção 1 do documento mestre.

---

## 2. Pré-requisitos no ambiente de destino

- PostgreSQL com o papel de aplicação `crm_app` (`NOSUPERUSER`/`NOBYPASSRLS`) já usado
  pelas demais tabelas; migrations rodam como **dono do schema** (não como `crm_app`).
- Redis disponível (locks dos crons) e `CRON_ENABLED` configurado como nos demais jobs.
- Node/Prisma como no CRM atual (Prisma 7.x; client gerado em
  `backend/src/generated/prisma`).
- **Opcional (só para busca semântica):** um endpoint de embeddings em `ai-services`
  (ver seção 5). Sem ele, a memória funciona 100% em modo textual, **sem regressão**.

---

## 3. Receber o código (já publicado nos remotes)

O código está **committado e publicado** na branch `claude/objective-boyd-209316` em
**`origin` (GitHub)** e **`gitlab`**, e a branch já foi **sincronizada com a `main` atual**
(merge `34c8404`) — então o **PR [#98](https://github.com/Kadu207/inova-crm-ai/pull/98)** está
**CLEAN / MERGEABLE** com **CI 100% verde**. Autorizado pelo Carlos, **sem merge em `main` e
sem deploy** (a integração/deploy é do MUSE). No repo de destino:

```bash
git fetch origin claude/objective-boyd-209316
git log --oneline main..origin/claude/objective-boyd-209316   # confere os commits da 072
git merge --no-ff origin/claude/objective-boyd-209316          # sem conflito (já sincronizada)
```

Commits da Spec 072 a conferir: `53d4b5f` (f1), `3b3118d` (f2), `7abe2f0` (f3), `98da0cf`
(f4), `b46074b` (f5), `3097229` (correção de acesso SUPPORT), `a07e15e` (fecho de
bloqueios de gate não-072) e o merge de sincronização `34c8404`. A branch também carrega
specs anteriores já integradas (045→074, incluídas as da `main` mais recente) — faça
merge/cherry-pick conforme a base do CRM de destino.

> **Coincidência de numeração (atenção):** na `main` atual, o número "072" já é usado por
> `specs/072-proposta-dados-cliente-pagamento`. Esta entrega é a **memória permanente**, em
> `specs/072-memoria-permanente` — pastas distintas, que convivem sem colisão de arquivos.
> O "072" é só coincidência de numeração, **não** o mesmo trabalho.

---

## 4. Passos de integração (ordem fixa)

1. **Integrar o código** (seção 3) na base do CRM.
2. **Instalar deps + gerar client:** `npm ci` e `npx prisma generate` no `backend`.
3. **Aplicar a migration** em staging primeiro:
   `npx prisma migrate deploy` (aplica `20261229120000_memoria_permanente`). Confere que
   as tabelas nasceram com RLS: `ENABLE`+`FORCE ROW LEVEL SECURITY` e policy
   `tenant_isolation` (ver seção 5 do doc mestre).
4. **Rodar o teste de isolamento RLS** com Postgres real:
   `RUN_RLS_INTEGRATION=1 npx jest src/ai-memory/ai-memory-rls.spec.ts` (fica _gated_ no
   dev; aqui é onde ele roda de verdade).
5. **Configurar env vars** (seção 6). No mínimo, nada é obrigatório: os defaults deixam
   a memória textual ativa e os embeddings desligados.
6. **(Opcional) Ligar busca semântica:** subir o modelo de embeddings em `ai-services`
   e setar `AI_EMBEDDINGS_URL` (+ token/model). Ver seção 5.
7. **Build e deploy** pelo fluxo normal (CI images → VPS load):
   [`docs/operations/ci-docker-images.md`](../../docs/operations/ci-docker-images.md).
8. **(Se ligou embeddings) Rodar o backfill** do acervo antigo até zerar (seção 5.2).
9. **Rodar o checklist de aceite** (seção 8) no ambiente real.

---

## 5. Busca semântica — opcional, aditiva

A memória nasce em **modo textual (FTS português)**, que basta e é barato. A busca
**semântica** por embeddings é um _upgrade opcional_ que **não** é pré-condição.

### 5.1 Ligar

1. Suba um endpoint de embeddings em `ai-services` com o contrato:
   `POST {AI_EMBEDDINGS_URL}` (bearer), corpo
   `{ "tenant_id": "<id>", "input": "<texto já sanitizado>" }`, resposta
   `{ "embedding": number[], "model": "<nome>" }` (também aceita
   `{ "data": [{ "embedding": [...] }] }`).
2. Setar `AI_EMBEDDINGS_URL` (e token/model — seção 6). A partir daí, novos `upsert`
   gravam vetor; a busca reclassifica por cosseno × importância × recência, degradando
   para textual se o serviço cair.

### 5.2 Backfill do acervo antigo (quando ligar embeddings)

Ligar a porta **não** re-embeda o que já existia. Reprocessse:

- **Comando admin, por tenant:** `POST /api/v1/ai-memory/backfill-embeddings`
  (`@Roles(ADMIN)`, bearer), body opcional `{ "max": 200 }`. Resposta
  `{ enabled, scanned, embedded, failed, remaining }`. **Re-execute enquanto
  `remaining > 0`.**
- **Ou deixe o cron `memory-backfill`** reprocessar em lotes por tenant (horário,
  no-op quando embeddings está desligado). Ao zerar, os ticks seguintes ficam baratos.

Com a porta **desligada** (default), tanto o endpoint quanto o cron são **no-op
honesto** (`enabled:false`), sem tocar banco nem `ai-services`.

---

## 6. Variáveis de ambiente (consolidado)

Todas **opcionais**: os defaults mantêm o comportamento atual. Nenhuma guarda segredo
neste doc — valores reais ficam no ambiente do MUSE/Carlos.

| Variável                       | Default             | Função                                                         |
| ------------------------------ | ------------------- | -------------------------------------------------------------- |
| `AI_EMBEDDINGS_URL`            | _(vazio = off)_     | Liga a porta de embeddings (HTTP `ai-services`).               |
| `AI_EMBEDDINGS_TOKEN`          | `AI_SERVICES_TOKEN` | Bearer do endpoint de embeddings (cai no token de serviço).    |
| `AI_EMBEDDINGS_MODEL`          | `ai-services`       | Rótulo do modelo gravado em `embedding_model`.                 |
| `AI_EMBEDDINGS_TIMEOUT_MS`     | `3000`              | Timeout por chamada de embedding (degrada para textual).       |
| `AI_MEMORY_SEMANTIC_POOL`      | `200`               | Teto do pool reclassificado por cosseno na busca.              |
| `AI_AGENT_MEMORY_LIMIT`        | `5`                 | Itens de memória anexados por run de IA (1–20).                |
| `AI_MEMORY_BACKFILL_MAX`       | `200`               | Teto de itens reprocessados por execução do backfill (1–2000). |
| `CRON_MEMORY_INGEST_EXPR`      | `30 * * * *`        | Cron do resumo por conversa resolvida.                         |
| `MEMORY_INGEST_LOOKBACK_HOURS` | `25`                | Janela de conversas resolvidas a reprocessar.                  |
| `MEMORY_INGEST_MAX_PER_TENANT` | `200`               | Teto de conversas por tenant por varredura.                    |
| `CRON_MEMORY_BACKFILL_EXPR`    | `45 * * * *`        | Cron do backfill de embeddings (no-op quando off).             |
| `RUN_RLS_INTEGRATION`          | _(vazio)_           | `=1` habilita o teste de isolamento RLS (precisa Postgres).    |

Reaproveita o `CRON_ENABLED` existente para ligar/desligar todos os crons.

---

## 7. Comportamento default e segurança (leia antes de subir)

- **Seguro por padrão / sem regressão.** Sem `AI_EMBEDDINGS_URL`, a busca é textual
  (como sempre). A injeção de memória na IA degrada para "run igual ao de hoje" quando
  não há memória ou o módulo não está presente. Nada no fluxo de mensagens de produção
  muda.
- **Multi-tenant + RLS.** As duas tabelas nascem com RLS `FORCE`; sem `app.tenant_id`
  definido, a policy **nega**. Zero query cross-tenant.
- **Backend é a fonte da regra.** IA/n8n **nunca** tocam o banco direto; consomem
  memória por HTTP (`GET /api/v1/ai-memory/context`).
- **LGPD.** `pii` por item, trilha de acesso, `forget` (tombstone: status `FORGOTTEN`,
  conteúdo zerado, embedding nulo) amarrado ao expurgo da Spec 018, e `export` por
  titular. O backfill **nunca** toca itens `FORGOTTEN`.
- **Sanitização de segredos** best-effort em todo texto que entra (`Bearer …`, `sk-…`,
  `ghp_…`, `senha:/password=/api_key:/token:`). É salvaguarda, não licença para enviar
  segredo à memória.
- **Idempotência.** `upsert` por `dedupeKey` reforça em vez de duplicar; crons
  auto-recuperam (a próxima varredura reprocessa o que faltou).

---

## 8. Checklist de aceite (validar no ambiente do MUSE)

- [ ] Migration `20261229120000_memoria_permanente` aplicada em staging sem erro.
- [ ] Tabelas com RLS `FORCE` e policy `tenant_isolation` presentes.
- [ ] `RUN_RLS_INTEGRATION=1` jest RLS **verde** (isolamento cross-tenant real).
- [ ] `POST /ai-memory` cria; reenviar com o mesmo `dedupeKey` **reforça** (não duplica).
- [ ] `GET /ai-memory/context` devolve top-K do tenant corrente (e nada de outro tenant).
- [ ] Cron `memory-ingest` gera `SUMMARY` por conversa resolvida (sem inflar `occurrences`).
- [ ] Expurgo LGPD reporta `aiMemoriesForgotten` e some com a memória do titular.
- [ ] **(Se ligou embeddings)** `backfill-embeddings` executa até `remaining = 0`.
- [ ] **(Se ligou embeddings)** busca com `q` reclassifica semanticamente; derruba o
      serviço → volta ao textual sem erro.
- [ ] Deploy (CI images → VPS) sobe sem quebrar os demais módulos.

---

## 9. Rollback

A entrega é aditiva, então o rollback é simples e sem perda de histórico omnichannel:

- **Desligar sem remover:** `CRON_ENABLED=false` (para os crons) e remover
  `AI_EMBEDDINGS_URL` (volta ao textual). O módulo fica inerte; nada mais usa as tabelas
  no caminho crítico.
- **Reverter código:** `git revert` dos commits da 072 (ou não fazer o merge). Como é
  aditivo, não há migração destrutiva a desfazer no código.
- **Tabelas:** manter (não guardam dado de outro módulo) ou dropar manualmente só se o
  ambiente exigir — elas não têm dependências de FK vindas de outras tabelas.

---

## 10. Referências

- Documento mestre (arquitetura, modelo de dados, API, honestidade EDD):
  [`documentacao-memoria-permanente.md`](documentacao-memoria-permanente.md).
- Spec e tarefas: [`spec.md`](spec.md), [`tasks-fatia-5.md`](tasks-fatia-5.md).
- Relatório de validação desta entrega:
  [`relatorio-validacao-072.md`](relatorio-validacao-072.md).
- Migration: `backend/prisma/migrations/20261229120000_memoria_permanente/migration.sql`.
- Ops/deploy: [`docs/operations/ci-docker-images.md`](../../docs/operations/ci-docker-images.md).

_Fim do guia — Inova CRM AI · Spec 072 · integração MUSE._
