# Memória Permanente — Inova CRM AI (Spec 075)

> **Correção Spec 075 (2026-12-30, separada do PR #98):** retenção segue a decisão
> b3 — **12 meses** para memória de lead/conversa/contato/empresa/usuário (e TENANT
> com PII), access_log 12 meses, **sem retenção ilimitada** de dado pessoal (única
> exceção: TENANT `pii=false` explícito e tombstones FORGOTTEN sem conteúdo).
> FORGOTTEN é terminal; forget/export/purge alcançam resumos CONVERSATION do titular
> e cópias em `aiSuggestion.metadata.memoryContext`; título/injeção só p/
> ADMIN/MANAGER; kill-switch próprio `AI_MEMORY_ENABLED` (default ligado;
> `false` desliga só a memória — nunca `CRON_ENABLED=false`). Onde o texto abaixo
> disser "infinita/ilimitada/permanente/`expiresAt=null`", vale esta correção.

**Versão do documento:** 1.5 · **Data:** 2026-12-29 · **Autor:** Agente de desenvolvimento (Inova TI)
**Escopo:** Fatias 1–5 entregues (backbone + ingestão/retenção/esquecimento + busca semântica off por default + injeção de contexto no fluxo de IA + backfill de embeddings do acervo antigo).

> Documento de entrega. Descreve o que é "memória permanente" neste CRM, como foi
> implementada a primeira fatia, e como implementá-la/estendê-la em outro projeto
> (MUSE). É material de projeto — **nenhum segredo** (token/senha/chave) aqui.

---

## 1. Sumário executivo

"Memória permanente" significa, neste CRM, **três frentes
complementares** que juntas fazem o sistema e seus agentes de IA _lembrarem_ ao
longo do tempo, sem perder histórico e sem vazar entre clientes (tenants):

- **Frente A — Memória de longo prazo da IA do produto.** O CRM passa a guardar
  fatos, preferências e resumos por tenant e por sujeito (cliente, lead, empresa,
  conversa, usuário) que a IA recupera como contexto nas próximas interações.
- **Frente B — Histórico omnichannel com retenção b3.** Conversas e mensagens
  (WhatsApp, Telegram etc.) deixam de ser efêmeras: ficam retidas e resumidas de
  forma pesquisável, com a memória derivada expirando em 12 meses.
- **Frente C — Memória permanente do agente de desenvolvimento.** Decisões,
  convenções e invariantes do projeto passam a viver em arquivo versionado
  (`.specify/memory/project-memory.md`), lido por qualquer agente antes de cada
  tarefa, para não "reaprender" o projeto a cada sessão.

A **Fatia 1** (entregue) implementa o _backbone_ da Frente A (tabelas, API, busca,
LGPD), cria a memória da Frente C e documenta tudo. A **Fatia 2** (entregue para
revisão) liga a ingestão automática: gera um resumo por conversa
resolvida (12 meses), trava a retenção b3 por teste e amarra o
"direito ao esquecimento" ao expurgo LGPD existente (ver seção 12). A **Fatia 3**
(entregue para revisão) dá à memória **busca semântica** por embeddings — **desligada
por default**, degradando para a busca textual atual, e ligada apenas quando houver um
endpoint de embeddings em `ai-services` (ver seção 13). A **Fatia 4** (entregue para
revisão) fecha a Frente A: o fluxo de IA do backend (`AiAgentsService`) **recupera**
memória relevante e a **anexa** à sugestão como contexto para o humano aprovar — sem
poluir o rascunho enviável e degradando honesto quando não há memória (ver seção 14).

### Princípios inegociáveis respeitados

| Princípio                  | Como foi aplicado                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| Multi-tenant + RLS         | Toda tabela nova nasce com Row Level Security e isolamento por `tenant_id`, na mesma migration. |
| Backend é a fonte da regra | Dedupe, ranqueamento, LGPD e limites moram no backend; a IA só consome via HTTP.                |
| Idempotência por desenho   | `upsert` idempotente por `dedupeKey` (reenvio reforça, não duplica).                            |
| Privacidade / LGPD         | Flag `pii`, trilha de acesso, "direito ao esquecimento" e portabilidade.                        |
| Auditoria                  | Escritas auditadas (interceptor global) + trilha própria de leituras sensíveis.                 |
| Honestidade (EDD)          | Só se declara validado com evidência; o que exige Postgres real roda no ambiente do cliente/CI. |

---

## 2. Glossário

- **Tenant:** cliente da plataforma. Todo dado pertence a exatamente um tenant.
- **Sujeito (`subjectId`):** a quem/ao que a memória se refere (um contato, lead,
  empresa, conversa ou usuário), dentro de um escopo.
- **Escopo (`scope`):** a dimensão da memória — `TENANT` (geral do cliente),
  `CONTACT`, `COMPANY`, `LEAD`, `CONVERSATION`, `USER`.
- **Tipo (`kind`):** a natureza do item — `FACT` (fato), `PREFERENCE` (preferência),
  `SUMMARY` (resumo), `EVENT` (evento), `ENTITY` (entidade), `INSIGHT` (percepção).
- **RLS (Row Level Security):** mecanismo do PostgreSQL que filtra linhas por
  política; aqui garante que um tenant nunca lê/escreve dados de outro.
- **FTS (Full-Text Search):** busca textual nativa do PostgreSQL (`to_tsvector` +
  `plainto_tsquery`), configurada em português.
- **Embedding:** vetor numérico que representa o significado de um texto; base da
  busca semântica (planejado para a Fatia 3).

---

## 3. Arquitetura

### 3.1 Onde a memória vive

```
            ┌──────────────────────────────────────────────┐
            │                  Frontend (Next.js)            │  só apresenta/chama API
            └───────────────┬──────────────────────────────┘
                            │ HTTP (JWT, tenant, @Roles)
            ┌───────────────▼──────────────────────────────┐
            │              Backend NestJS (fonte da regra)   │
            │   módulo ai-memory:                            │
            │   - upsert idempotente (dedupeKey)             │
            │   - busca FTS + ranqueamento                   │
            │   - contexto top-K para a IA                   │
            │   - LGPD: esquecer / exportar                  │
            │   - trilha de acesso                           │
            └───────┬───────────────────────────┬───────────┘
                    │ Prisma (RLS por tenant)    │ HTTP
            ┌───────▼───────────┐        ┌───────▼───────────┐
            │  PostgreSQL        │        │  ai-services       │
            │  ai_memory_items   │        │  (FastAPI)         │
            │  ai_memory_access_ │        │  consome contexto  │
            │        log         │        │  via API do backend│
            └────────────────────┘        └────────────────────┘
```

Regra dura mantida: **IA e orquestradores (n8n) nunca tocam o banco direto** — só o
backend acessa o PostgreSQL; a IA pede contexto de memória por HTTP.

### 3.2 Fluxos principais

1. **Gravar/reforçar memória** → `POST /api/v1/ai-memory`. Se vier `dedupeKey` e já
   existir item com a mesma chave no tenant, o item é **reforçado** (occurrences++,
   mantém a maior importância, `lastReinforcedAt = agora`) em vez de duplicado.
2. **Buscar** → `GET /api/v1/ai-memory?q=...` usa FTS em português, ranqueando por
   relevância textual × importância × recência.
3. **Contexto para a IA** → `GET /api/v1/ai-memory/context?scope=...&subjectId=...`
   devolve os top-K itens ativos para injetar no prompt.
4. **LGPD — esquecer** → `POST /api/v1/ai-memory/forget` transforma os itens do
   titular em _tombstones_ (status `FORGOTTEN`, conteúdo zerado, embedding nulo),
   preservando a trilha de auditoria.
5. **LGPD — exportar** → `GET /api/v1/ai-memory/export` devolve tudo sobre um titular.

---

## 4. Modelo de dados

### 4.1 Enums

| Enum           | Valores                                            |
| -------------- | -------------------------------------------------- |
| `MemoryScope`  | TENANT, USER, CONTACT, COMPANY, LEAD, CONVERSATION |
| `MemoryKind`   | FACT, PREFERENCE, SUMMARY, EVENT, ENTITY, INSIGHT  |
| `MemoryStatus` | ACTIVE, ARCHIVED, FORGOTTEN                        |

### 4.2 Tabela `ai_memory_items`

| Coluna                  | Tipo                  | Notas                                                                           |
| ----------------------- | --------------------- | ------------------------------------------------------------------------------- |
| id                      | text (cuid)           | PK                                                                              |
| tenant_id               | text                  | FK → tenants, **RLS**                                                           |
| scope                   | MemoryScope           | dimensão                                                                        |
| subject_id              | text?                 | a quem se refere                                                                |
| kind                    | MemoryKind            | natureza                                                                        |
| title                   | text?                 | título curto opcional                                                           |
| content                 | text                  | texto da memória (sanitizado)                                                   |
| importance              | int (0)               | relevância 0–100 (ranqueamento)                                                 |
| occurrences             | int (1)               | quantas vezes foi reforçada                                                     |
| last_reinforced_at      | timestamptz?          | último reforço                                                                  |
| pii                     | bool (true)           | dado pessoal? (LGPD)                                                            |
| status                  | MemoryStatus (ACTIVE) | ciclo de vida                                                                   |
| source_type             | text?                 | CONVERSATION / AI_SUGGESTION / MANUAL / SYSTEM / IMPORT                         |
| source_id               | text?                 | id da origem                                                                    |
| dedupe_key              | text?                 | chave de deduplicação idempotente                                               |
| expires_at              | timestamptz?          | expiração (default +12 meses p/ dado pessoal; nulo só TENANT sem PII/tombstone) |
| embedding               | jsonb?                | **placeholder** p/ vetor (Fatia 3; hoje nulo)                                   |
| embedding_model         | text?                 | modelo do vetor                                                                 |
| created_by_id           | text?                 | autor                                                                           |
| created_at / updated_at | timestamptz           |                                                                                 |

**Índices:** `(tenant_id)`, `(tenant_id, scope, subject_id)`, `(tenant_id, kind)`,
`(tenant_id, status)`, **único** `(tenant_id, dedupe_key)` e **GIN FTS**
`to_tsvector('portuguese', coalesce(title,'') || ' ' || content)`.

### 4.3 Tabela `ai_memory_access_log`

Trilha de leituras/ações sensíveis (LGPD): `id`, `tenant_id` (RLS), `actor_id?`,
`action` (READ/SEARCH/CONTEXT/EXPORT/FORGET/REINFORCE), `scope?`, `subject_id?`,
`query?` (sanitizada), `result_count?`, `created_at`. Índices por
`(tenant_id)`, `(tenant_id, action, created_at)`, `(tenant_id, subject_id)`.

### 4.4 Por que `embedding` é placeholder

A busca hoje é **textual (FTS)**, suficiente e barata. A busca **semântica** por
vetores exige a extensão `pgvector`, ainda não instalada neste ambiente; para não
bloquear a entrega, a coluna `embedding` nasce como `jsonb` nulo e é promovida a
`vector` na Fatia 3, sem quebrar nada.

---

## 5. Isolamento e segurança (RLS)

Toda tabela nova nasce, **na mesma migration**, com:

```sql
ALTER TABLE "ai_memory_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_memory_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ai_memory_items"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "ai_memory_items" TO crm_app;
```

- O backend define `app.tenant_id` por requisição (GUC dentro da transação,
  `PrismaService.withTenant`), de modo que **sem tenant definido a política nega**.
- O papel de aplicação `crm_app` é `NOSUPERUSER`/`NOBYPASSRLS` e recebe só DML (sem
  DDL). Migrations rodam como dono do schema.
- Teste de isolamento cross-tenant incluído (gated por `RUN_RLS_INTEGRATION=1`).

---

## 6. API (contrato)

Base: `/api/v1/ai-memory`. Toda rota é autenticada (JWT) e declara `@Roles`
explicitamente (rota sem papel nasce fechada → 403).

| Método | Rota             | Papéis         | Função                                       |
| ------ | ---------------- | -------------- | -------------------------------------------- |
| POST   | `/`              | ADMIN, MANAGER | Criar/reforçar (idempotente por `dedupeKey`) |
| GET    | `/`              | ADMIN, MANAGER | Listar/buscar (FTS via `q`)                  |
| GET    | `/context`       | ADMIN, MANAGER | Top-K para contexto da IA                    |
| GET    | `/:id`           | ADMIN, MANAGER | Detalhe                                      |
| PATCH  | `/:id`           | ADMIN, MANAGER | Editar / arquivar                            |
| POST   | `/:id/reinforce` | ADMIN, MANAGER | Reforçar (occurrences++)                     |
| POST   | `/forget`        | ADMIN          | LGPD — esquecer titular                      |
| GET    | `/export`        | ADMIN          | LGPD — exportar titular                      |

> Nota de permissão (corrigida na validação de entrega): leitura restrita a **ADMIN e
> MANAGER**. **SUPPORT** (técnico de campo — spec 048/050) é **negado**: a memória agrega
> PII de vários titulares, fora do escopo do app do técnico. O teste de cobertura spec-050
> (`auth/support-access-denied.spec.ts`) registra o `AiMemoryController` e exige essa
> negação explícita — controller novo que libere SUPPORT fora da allowlist quebra o teste.
> O acesso parcial de SALES "ao próprio cliente" exige amarrar o vínculo usuário↔cliente e
> fica para refinamento posterior — por padrão deny (nasce fechada).

### 6.1 Exemplo — gravar/reforçar

```http
POST /api/v1/ai-memory
Authorization: Bearer <jwt>
Content-Type: application/json

{
  "scope": "CONTACT",
  "subjectId": "ct_123",
  "kind": "PREFERENCE",
  "title": "Canal preferido",
  "content": "Cliente prefere contato por WhatsApp à tarde.",
  "importance": 60,
  "dedupeKey": "ct_123:canal-preferido"
}
```

### 6.2 Exemplo — contexto para a IA

```http
GET /api/v1/ai-memory/context?scope=CONTACT&subjectId=ct_123&limit=8
```

Retorna até 8 itens ativos, ordenados por importância × recência (e por relevância
textual quando `q` é informado).

---

## 7. Sanitização de segredos

Antes de gravar, `content`/`title` passam por redação best-effort de padrões de alta
confiança (RNF-05): `Bearer <token>`, `sk-…`, `ghp_…`, e valores rotulados
(`senha: …`, `password=…`, `api_key: …`, `token: …`). O valor é mascarado como
`[REDACTED]`, preservando o rótulo. É uma salvaguarda, **não** substitui a regra de
nunca enviar segredo à memória; o alcance é heurístico e está declarado.

---

## 8. Como implementar em outro projeto (MUSE)

Passo a passo mínimo para reproduzir a Frente A:

1. **Migration aditiva, RLS desde o nascimento.** Crie os enums e as duas tabelas;
   habilite `ENABLE`+`FORCE ROW LEVEL SECURITY`, a policy `tenant_isolation` e os
   grants ao papel restrito, na mesma migration. Adicione o índice GIN de FTS.
2. **Modelo no ORM** (aqui Prisma): dois modelos + relações do tenant; mapeie para as
   tabelas (`@@map`). Regenere o client.
3. **Serviço (fonte da regra):** `upsert` idempotente por `dedupeKey`, `searchItems`
   (FTS com `q`; senão ordenação por importância/recência), `context` top-K,
   `reinforce`, `update`, `forgetSubject` (LGPD), `exportSubject` e `logAccess`.
4. **Controller:** rotas REST, **toda** com papéis explícitos; `forget`/`export`
   só ADMIN. Ordene rotas estáticas (`/context`, `/export`, `/forget`) antes de `/:id`.
5. **Sanitização:** função de redação aplicada em todo texto que entra.
6. **Testes:** unidade (dedupe/reforço, LGPD, sanitização, exclusão de `FORGOTTEN`
   por padrão) + teste de isolamento cross-tenant gated por variável de ambiente.
7. **Injeção de contexto (Fatia 4):** antes de chamar o modelo de IA, busque o
   contexto via API e inclua no prompt.

> Se o projeto MUSE não for multi-tenant, as colunas/políticas de RLS podem ser
> simplificadas — mas mantenha a sanitização, o `dedupeKey` idempotente e a trilha
> de acesso/LGPD, que independem de multi-tenancy.

---

## 9. Testes e verificação (estado honesto)

| Verificação                     | Estado        | Observação                                                                                                                                                                      |
| ------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma validate`               | ✅ PASS       | schema válido com os modelos novos                                                                                                                                              |
| `prisma generate`               | ✅            | client regenerado com `AiMemoryItem`/`AiMemoryAccessLog`                                                                                                                        |
| Typecheck (`tsc`)               | ✅            | limpo no módulo; resta 1 erro **pré-existente** no `calendar` (não é desta entrega)                                                                                             |
| ESLint                          | ✅ 0 warnings | no módulo `ai-memory`                                                                                                                                                           |
| Testes unitários Fatia 1 (Jest) | ✅ 16 passam  | sanitizer + serviço (dedupe/reforço, LGPD, busca, bloqueios)                                                                                                                    |
| Testes unitários Fatia 2 (Jest) | ✅ passam     | resumo determinístico, ingestão idempotente (guard de obsolescência), `forgetSubjectsInTx`, purge esquece memória, guarda de retenção (nunca deleta conversa/mensagem), cron    |
| Teste RLS cross-tenant          | ⏸️ gated      | roda com `RUN_RLS_INTEGRATION=1` e **Postgres real** (ambiente do cliente/CI)                                                                                                   |
| Aplicação da migration          | ⏸️ pendente   | Fatia 1 (sem tabela nova na Fatia 2); aplicar em staging/CI antes de produção                                                                                                   |
| Cron/scheduler + RabbitMQ real  | ⏸️ ambiente   | ingestão por cron e eventos só validam de ponta a ponta no ambiente do Carlos/CI                                                                                                |
| Testes unitários Fatia 3 (Jest) | ✅ passam     | cosseno/rerank, provedor HTTP (mock de `fetch`, degradação), upsert grava embedding, reclassificação semântica e fallback textual                                               |
| Modelo de embeddings real       | ⏸️ ambiente   | qualidade semântica depende de um endpoint de embeddings em `ai-services` (ligado por `AI_EMBEDDINGS_URL` no ambiente do Carlos/CI)                                             |
| Testes unitários Fatia 4 (Jest) | ✅ passam     | compat sem memória, recupera nos escopos certos (TENANT + CONVERSATION), não polui o rascunho (preço na memória não quebra a guarda), degradação ao lançar, replay via metadata |

**Transparência:** a migration e o isolamento RLS só se validam de ponta a ponta com
um PostgreSQL real, que não existe neste worktree de desenvolvimento. As asserções
estáticas sobre o SQL da migration rodam aqui; o teste de integração cross-tenant
fica gated para o ambiente do Carlos/CI.

---

## 10. Roteiro das próximas fatias

- **Fatia 2 — Ingestão e retenção automáticas (Frente B).** ✅ Entregue para revisão
  (detalhe na seção 12): resumo `SUMMARY` por conversa resolvida (12 meses), retenção
  b3 travada por teste e `forget` amarrado ao expurgo LGPD.
- **Fatia 3 — Busca semântica.** ✅ Entregue para revisão (detalhe na seção 13): porta
  de embeddings (HTTP `ai-services`, off por default) + reclassificação por cosseno no
  backend sobre o `embedding` (jsonb), degradando para textual. pgvector/ANN fica como
  otimização de escala opcional.
- **Fatia 4 — Injeção na IA.** ✅ Entregue para revisão (detalhe na seção 14): o
  `AiAgentsService` recupera top-K de memória (`AiMemoryService.context`, escopos TENANT
  - CONVERSATION) e a anexa à sugestão como contexto estruturado para o humano — sem
    poluir o rascunho enviável. Consumo por um LLM real em `ai-services` (via
    `GET /ai-memory/context`) fica como contrato aditivo para o ambiente do Carlos.

---

## 11. Checklist de entrega (Fatia 1)

- [x] Spec + modelo de dados documentados (`specs/075-memoria-permanente/`).
- [x] Migration aditiva com RLS, FTS e grants mínimos.
- [x] Modelos Prisma + getters no `PrismaService`.
- [x] Módulo `ai-memory` (DTOs, serviço, controller, módulo) registrado.
- [x] Sanitização de segredos.
- [x] Testes unitários verdes + teste de isolamento gated.
- [x] Memória do agente de dev (`.specify/memory/project-memory.md`) + AGENTS.md.
- [x] Documentação em `.md`, `.docx` e `.pdf`.
- [ ] Aplicar migration em staging/CI e rodar o teste RLS com Postgres real.
- [ ] Decisão de push/PR/deploy (fora do escopo: commit na branch, sem push).

---

## 12. Fatia 2 — ingestão, retenção e esquecimento (entregue para revisão)

A Fatia 2 operacionaliza as frentes **A** (resumo pós-conversa) e **B**
(retenção b3) e amarra o **direito ao esquecimento** (LGPD) ao expurgo
existente. **Não cria tabela nova** e **não toca o fluxo de mensagens de produção**.

### 12.1 Resumo por conversa (frentes A/B, 12 meses)

`ConversationMemoryService` monta, de forma **determinística**, um resumo por conversa
`RESOLVED` e grava como memória `SUMMARY` (`expiresAt` = +12 meses, b3):

- **Escopo/sujeito:** `CONVERSATION` / `conversationId`; origem `sourceType=CONVERSATION`.
- **Idempotência:** `dedupeKey = conversation:<id>:summary` — reenviar **reforça**,
  não duplica. Uma **guarda de obsolescência** pula a conversa quando o resumo já
  reflete a última mensagem (`resumo.updatedAt >= últimaMensagem.sentAt`), de modo que
  varreduras repetidas **não inflam `occurrences`**.
- **Conteúdo:** período, canal, contagem de mensagens (recebidas/enviadas) e trechos
  da primeira/última mensagem — tudo passando pela sanitização de segredos do `upsert`.
- **Por que determinístico:** o backend continua a **fonte da regra** e não chama LLM
  aqui; o modelo real entra **atrás desta política** na Fatia 4, sem mudar o contrato.

### 12.2 Gatilho (cron) e configuração

Um cron em `PlatformJobsService` (`runConversationMemoryIngestion`) varre, por tenant,
as conversas resolvidas recentes e garante o resumo de cada uma. Características:

- **Lock Redis próprio** (`crm:cron:memory-ingest`) — só uma instância roda por vez.
- **Fora do caminho de request** da conversa: zero latência/risco no atendimento;
  se uma varredura falhar ou for perdida, a próxima reprocessa (auto-recuperação).
- **Respeita `CRON_ENABLED`** (igual aos demais jobs).

| Variável de ambiente           | Default      | Função                                       |
| ------------------------------ | ------------ | -------------------------------------------- |
| `CRON_MEMORY_INGEST_EXPR`      | `30 * * * *` | expressão cron da varredura (horária)        |
| `MEMORY_INGEST_LOOKBACK_HOURS` | `25`         | janela de conversas resolvidas a reprocessar |
| `MEMORY_INGEST_MAX_PER_TENANT` | `200`        | teto de conversas por tenant por varredura   |

### 12.3 Retenção b3 de 12 meses (frente B) — travada por teste

Confirmado que **nada** no backend apaga `conversations`/`conversation_messages` — o
histórico omnichannel é retido por desenho. Um **teste-guarda** garante que o expurgo
LGPD **nunca** deleta conversa ou mensagem. O índice `SUMMARY` permanente torna esse
histórico **recuperável** por busca textual (e, na Fatia 3, semântica).

### 12.4 Esquecimento amarrado ao expurgo LGPD (spec 018)

Quando o expurgo LGPD faz _hard-delete_ de contato/lead/empresa _soft-deletado_ além
do prazo, a memória de IA desses titulares precisa sumir junto. A Fatia 2 coleta os
ids que serão expurgados e esquece a memória deles **na mesma transação** do delete
(`AiMemoryService.forgetSubjectsInTx`), evitando memória **órfã** (se fosse depois do
commit e o processo caísse, o titular já não existiria para ser reencontrado). O
resultado do expurgo passa a reportar `aiMemoriesForgotten`.

### 12.5 Checklist da Fatia 2

- [x] `ConversationMemoryService` gera `SUMMARY` idempotente por conversa resolvida (expira em 12 meses).
- [x] Guarda de obsolescência evita reforço espúrio em varreduras repetidas.
- [x] Cron com lock próprio, janela/limite por env, fora do caminho de request.
- [x] Retenção b3 travada por teste (expirados filtrados/apagados; access_log >12 meses apagado).
- [x] `forget` do titular amarrado ao expurgo LGPD, na mesma transação, com contagem.
- [x] `tsc`, `eslint`, `prettier`, `jest` do módulo verdes.
- [ ] Validar cron/RabbitMQ e comportamento multi-tenant real no ambiente do Carlos/CI.
- [ ] Decisão de push/PR/deploy (fora do escopo: commit na branch, sem push).

---

## 13. Fatia 3 em detalhe — busca semântica por embeddings

### 13.1 Decisão de arquitetura

A busca semântica entra **sem acoplar o CRM a uma infraestrutura que ainda não
existe**. Três escolhas sustentam isso:

1. **Porta de embeddings desligada por default.** O `AiMemoryService` recebe um
   `EmbeddingProvider` opcional. Sem `AI_EMBEDDINGS_URL`, o provedor é o
   `DisabledEmbeddingProvider`: `embed()` devolve `null`, nada muda, a busca segue
   **textual** (FTS). Com a URL, usa o `AiServicesEmbeddingProvider` (HTTP para
   `ai-services`). A IA fala por HTTP; o backend continua sendo a fonte da regra.
2. **Sem migração no pipeline / sem pgvector obrigatório.** O campo `embedding`
   permanece `jsonb` (array de floats, criado na Fatia 1). Não há migração nova nesta
   fatia — logo, **nenhum deploy quebra** por extensão `vector` ausente. A
   similaridade é calculada em TypeScript (cosseno), sobre um **pool** de itens
   ACTIVE do tenant/escopo (teto `AI_MEMORY_SEMANTIC_POOL`, default 200). pgvector +
   índice ANN ficam como **otimização de escala opcional** (apêndice 13.4), a aplicar
   no ambiente do Carlos quando o volume justificar.
3. **Degradação honesta (RNF-07).** Se o endpoint de embeddings cair, der timeout ou
   responder algo inesperado, o provedor devolve `null` e a busca **volta ao textual**
   sem erro para o chamador. Nenhuma request de memória depende do serviço de IA estar
   de pé.

### 13.2 Como funciona

- **Gravação (`upsert`).** Com a porta ativa, o serviço gera o embedding de
  `title + content` (já sanitizado, sem segredo) **fora da transação** e grava em
  `embedding`/`embeddingModel`. Porta desligada ou indisponível → grava o item sem
  vetor (ou mantém o vetor anterior num reforço).
- **Recuperação (`search`/`context`).** Com um termo `q` e a porta ativa, o serviço
  busca um pool ordenado por importância/recência e **reclassifica por cosseno ×
  importância × recência**, cortando no limite pedido. Sem `q`, ou com a porta
  desligada, ou se o embedding da consulta falhar, mantém-se **exatamente** o caminho
  atual (FTS/listagem).

### 13.3 Contrato do endpoint de embeddings (a habilitar no ambiente do Carlos)

`POST {AI_EMBEDDINGS_URL}` (bearer AI token), corpo
`{ "tenant_id": "<id>", "input": "<texto já sanitizado>" }`, resposta
`{ "embedding": number[], "model": "<nome>" }` (também aceita
`{ "data": [{ "embedding": [...] }] }`). Variáveis: `AI_EMBEDDINGS_URL` (liga a
porta), `AI_EMBEDDINGS_TOKEN`/`AI_SERVICES_TOKEN` (bearer), `AI_EMBEDDINGS_MODEL`
(rótulo), `AI_EMBEDDINGS_TIMEOUT_MS` (default 3000), `AI_MEMORY_SEMANTIC_POOL`
(default 200). Enquanto não existir o modelo real em `ai-services`, a porta fica
desligada e a busca é textual — **sem regressão**.

### 13.4 Apêndice — pgvector/ANN (otimização opcional, ambiente do Carlos)

Quando o volume por tenant crescer, dá para promover `embedding` para o tipo
`vector` (extensão `pgvector`), criar índice ANN e trocar o pool+cosseno por uma
ordenação no banco. É **aditivo**: a porta e o contrato acima não mudam; muda só onde
o cosseno é calculado. Fica fora do pipeline automático justamente para não exigir a
extensão em todo deploy.

### 13.5 Honestidade (EDD)

Os testes desta fatia validam o **consumidor**: cosseno/reclassificação (puro),
provedor HTTP com `fetch` mockado (parsing + degradação em erro/timeout/HTTP≠200),
gravação do vetor no `upsert` e a reclassificação semântica com _fallback_ textual.
A **qualidade semântica real** (quais memórias o modelo acha parecidas) depende do
modelo de embeddings em `ai-services`, que só existe no ambiente do Carlos/CI — isso
não é afirmado como pronto aqui.

### 13.6 Checklist da Fatia 3

- [x] Porta `EmbeddingProvider` (desligada por default) + fábrica por config.
- [x] Util de cosseno/reclassificação puro e testado.
- [x] Provedor HTTP `ai-services` com timeout e degradação honesta.
- [x] `upsert` grava embedding quando a porta está ativa (fora da transação).
- [x] `search` reclassifica por similaridade, com _fallback_ textual.
- [x] `tsc`, `eslint`, `prettier`, `jest` do módulo verdes.
- [ ] Habilitar endpoint real de embeddings em `ai-services` (ambiente do Carlos/CI).
- [ ] Opcional: pgvector/ANN quando o volume justificar.
- [ ] Decisão de push/PR/deploy (fora do escopo: commit na branch, sem push).

---

## 14. Fatia 4 em detalhe — injeção do contexto de memória na IA

### 14.1 Onde a injeção acontece (e por quê)

A promessa da **Frente A** é "a IA recupera a memória como contexto". Hoje, o motor que
produz sugestões é **determinístico e vive no backend** (`AiAgentsService`, Spec 039) —
o backend ainda não chama `ai-services`. Então a injeção acontece **onde a decisão é
tomada**: no próprio `AiAgentsService`, e não num hop HTTP que ainda não existe. Isso
mantém o backend como fonte da regra e **não muda nada em `ai-services`** (sem risco no
gate de pytest, sem dependência de um modelo que não está de pé).

### 14.2 Como funciona

- **Recuperação.** Antes de persistir o run, o agente chama `AiMemoryService.context`
  (que reaproveita a busca textual da Fatia 1 e a semântica da Fatia 3) nos escopos que
  o run conhece: **TENANT** (fatos/preferências do tenant) e **CONVERSATION** quando há
  `conversationId`. O texto do run entra como `q` para priorizar. Teto
  `AI_AGENT_MEMORY_LIMIT` (default 5). Cada acesso é auditado como `CONTEXT`.
- **Sem poluir o rascunho enviável.** A memória **não** é concatenada ao `content` que
  o humano envia — as guardas de preço/segredo continuam cobrindo só o rascunho (uma
  memória que mencione "R$ 500" não derruba o run). A memória vai como **contexto
  estruturado**: `memory[]` no resultado e `metadata.memoryContext` na sugestão
  (`id/scope/kind/title/importance`, **sem conteúdo cru**), para o humano ver "o que a
  IA lembrou" ao aprovar.
- **Degradação honesta.** Sem `AiMemoryModule` injetado, com erro na busca ou sem
  memória, o run segue **idêntico** ao de hoje (lista vazia). Nunca lança.
- **Idempotência intacta.** A memória não entra no _fingerprint_ do run; no _replay_,
  `memory` é reconstruído de `metadata.memoryContext`.

### 14.3 Configuração

| Variável de ambiente    | Default | Função                                           |
| ----------------------- | ------- | ------------------------------------------------ |
| `AI_AGENT_MEMORY_LIMIT` | `5`     | teto de itens de memória anexados por run (1–20) |

### 14.4 Contrato para o futuro LLM em `ai-services`

Quando `ai-services` ganhar um modelo real, ele consome a **mesma** memória por
`GET /ai-memory/context?scope=…&subjectId=…&q=…` (bearer) — endpoint que já existe
desde a Fatia 1. A injeção de hoje é a realização da Frente A para o motor atual; o hop
HTTP é **aditivo** e não muda o que foi entregue.

### 14.5 Honestidade (EDD)

Valida-se **recuperar + anexar + degradar** (com `AiMemoryService` fake). **Não** se
afirma que "a IA raciocina sobre a memória": o motor é determinístico; a memória é
recuperada e **exibida** ao humano que aprova. O raciocínio por um LLM real é trabalho
do ambiente do Carlos quando `ai-services` tiver o modelo.

### 14.6 Checklist da Fatia 4

- [x] `AiMemoryModule` injetado em `AiAgentsModule`; dep `@Optional()` (compat total).
- [x] Recuperação top-K nos escopos TENANT + CONVERSATION, priorizada pelo run.
- [x] Memória anexada como contexto estruturado — fora do rascunho enviável.
- [x] Degradação honesta (sem serviço / erro / vazio → run igual ao de hoje).
- [x] Idempotência preservada; `replay` reconstrói a memória do `metadata`.
- [x] `tsc`, `eslint`, `prettier`, `jest` do módulo verdes.
- [ ] Escopos CONTACT/LEAD/COMPANY quando o run carregar esses ids (fiação futura).
- [ ] Consumo por LLM real em `ai-services` (contrato já disponível).
- [ ] Decisão de push/PR/deploy (fora do escopo: commit na branch, sem push).

## 15. Fatia 5 em detalhe — backfill de embeddings

### 15.1 O problema que resolve

A revisão da Fatia 3 apontou: **ligar a porta de embeddings não re-embeda o acervo
antigo.** Memórias criadas com a porta desligada (o default) ficam sem vetor; na busca
semântica elas recebem similaridade **-1** e afundam (ainda ordenadas por
importância/recência — nunca pior que o textual) até o próximo `upsert` reescrevê-las.
O backfill reprocessa esse acervo para que a semântica também o alcance.

### 15.2 Como funciona

- **Candidatos.** `status <> FORGOTTEN` (ACTIVE/ARCHIVED; **nunca** FORGOTTEN — LGPD, e
  já sem conteúdo) com `embeddingModel` nulo **ou** diferente do modelo atual (cobre uma
  futura troca de modelo). O filtro usa o escalar `embeddingModel`, não o jsonb
  `embedding` — como o `upsert` grava os dois juntos, o rótulo do modelo é o sinal fiel
  de "tem vetor atual".
- **Idempotente, sob RLS, fora da tx.** Só toca o que falta. O vetor é gerado **fora** da
  transação (chamada HTTP) e cada gravação roda sob **RLS (GUC)** via `withTenant` — por
  isso funciona tanto na request (endpoint admin) quanto no cron (sem request). Bounded
  por `max` (default 200, teto 2000); devolve `remaining` para o operador re-executar até
  zerar.
- **No-op honesto.** Com a porta desligada (default em produção), retorna
  `{ enabled: false, … }` sem tocar banco nem `ai-services`. O comportamento de produção
  **não muda** até o Carlos ligar embeddings (`AI_EMBEDDINGS_URL`).
- **Degradação por item.** Se o provedor falhar/der timeout num item, ele conta em
  `failed` e **permanece sem vetor** (não regride, não trava a varredura); o próximo
  backfill tenta de novo.

**Duas superfícies:**

1. **Comando admin** — `POST /ai-memory/backfill-embeddings` (`@Roles(ADMIN)`, por
   tenant, body opcional `{ "max": 200 }`). Resposta:
   `{ enabled, scanned, embedded, failed, remaining }`. Auditado como acesso `BACKFILL`.
   Re-execute enquanto `remaining > 0`.
2. **Cron de auto-recuperação** — `memory-backfill` chama `backfillAllTenants` em lotes
   limitados por tenant; lock Redis próprio, gate `CRON_ENABLED`, no-op quando a porta
   está desligada. Ao zerar o acervo pendente, os ticks seguintes ficam baratos.

### 15.3 Configuração

| Variável de ambiente        | Default      | Função                                                  |
| --------------------------- | ------------ | ------------------------------------------------------- |
| `AI_MEMORY_BACKFILL_MAX`    | `200`        | teto de itens reprocessados por execução (1–2000)       |
| `CRON_MEMORY_BACKFILL_EXPR` | `45 * * * *` | expressão cron da auto-recuperação (horária, no-op off) |

### 15.4 Honestidade (EDD)

Valida-se (provider fake) o **no-op desligado**, a **gravação do vetor + contagem de
`remaining`**, o **`failed`** na indisponibilidade e a **varredura multi-tenant**; e o
cron (lock/skip/no-op). O **endpoint real de embeddings** e a **qualidade semântica**
seguem dependendo do modelo em `ai-services`, no ambiente do Carlos/CI.

### 15.5 Checklist da Fatia 5

- [x] `backfillEmbeddings`/`backfillAllTenants` no `AiMemoryService` (RLS, fora da tx).
- [x] Endpoint admin `POST /ai-memory/backfill-embeddings` + `BackfillEmbeddingsDto`.
- [x] Cron `memory-backfill` no `PlatformJobsService` (lock próprio, no-op off).
- [x] Acesso `BACKFILL` auditado; candidatos nunca incluem FORGOTTEN (LGPD).
- [x] `tsc`, `eslint`, `prettier`, `jest` dos módulos verdes.
- [ ] Ligar a porta real de embeddings e rodar o backfill no ambiente do Carlos/CI.
- [ ] Decisão de push/PR/deploy (fora do escopo: commit na branch, sem push).

---

_Fim do documento — Inova CRM AI · Spec 075 · Fatias 1–5._
