# Memória Permanente — Inova CRM AI (Spec 072)

**Versão do documento:** 1.0 · **Data:** 2026-12-29 · **Autor:** Agente de desenvolvimento (Inova TI)
**Escopo:** Fatia 1 entregue (backbone) + roteiro das fatias seguintes.

> Documento de entrega. Descreve o que é "memória permanente" neste CRM, como foi
> implementada a primeira fatia, e como implementá-la/estendê-la em outro projeto
> (MUSE). É material de projeto — **nenhum segredo** (token/senha/chave) aqui.

---

## 1. Sumário executivo

"Memória permanente" (ou "memória infinita") significa, neste CRM, **três frentes
complementares** que juntas fazem o sistema e seus agentes de IA _lembrarem_ ao
longo do tempo, sem perder histórico e sem vazar entre clientes (tenants):

- **Frente A — Memória de longo prazo da IA do produto.** O CRM passa a guardar
  fatos, preferências e resumos por tenant e por sujeito (cliente, lead, empresa,
  conversa, usuário) que a IA recupera como contexto nas próximas interações.
- **Frente B — Retenção ilimitada do histórico omnichannel.** Conversas e mensagens
  (WhatsApp, Telegram etc.) deixam de ser efêmeras: ficam retidas e resumidas de
  forma permanente e pesquisável.
- **Frente C — Memória permanente do agente de desenvolvimento.** Decisões,
  convenções e invariantes do projeto passam a viver em arquivo versionado
  (`.specify/memory/project-memory.md`), lido por qualquer agente antes de cada
  tarefa, para não "reaprender" o projeto a cada sessão.

A **Fatia 1** (entregue) implementa o _backbone_ da Frente A (tabelas, API, busca,
LGPD), cria a memória da Frente C e documenta tudo. As Frentes B (ingestão/retenção
automática) e a busca semântica por embeddings ficam para as fatias seguintes, já
planejadas.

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
  `SUMMARY` (resumo), `DECISION` (decisão), `RELATIONSHIP` (relação), `OTHER`.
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

| Enum           | Valores                                                  |
| -------------- | -------------------------------------------------------- |
| `MemoryScope`  | TENANT, CONTACT, COMPANY, LEAD, CONVERSATION, USER       |
| `MemoryKind`   | FACT, PREFERENCE, SUMMARY, DECISION, RELATIONSHIP, OTHER |
| `MemoryStatus` | ACTIVE, ARCHIVED, FORGOTTEN                              |

### 4.2 Tabela `ai_memory_items`

| Coluna                  | Tipo                  | Notas                                                   |
| ----------------------- | --------------------- | ------------------------------------------------------- |
| id                      | text (cuid)           | PK                                                      |
| tenant_id               | text                  | FK → tenants, **RLS**                                   |
| scope                   | MemoryScope           | dimensão                                                |
| subject_id              | text?                 | a quem se refere                                        |
| kind                    | MemoryKind            | natureza                                                |
| title                   | text?                 | título curto opcional                                   |
| content                 | text                  | texto da memória (sanitizado)                           |
| importance              | int (0)               | relevância 0–100 (ranqueamento)                         |
| occurrences             | int (1)               | quantas vezes foi reforçada                             |
| last_reinforced_at      | timestamptz?          | último reforço                                          |
| pii                     | bool (true)           | dado pessoal? (LGPD)                                    |
| status                  | MemoryStatus (ACTIVE) | ciclo de vida                                           |
| source_type             | text?                 | CONVERSATION / AI_SUGGESTION / MANUAL / SYSTEM / IMPORT |
| source_id               | text?                 | id da origem                                            |
| dedupe_key              | text?                 | chave de deduplicação idempotente                       |
| expires_at              | timestamptz?          | expiração opcional (nulo = permanente)                  |
| embedding               | jsonb?                | **placeholder** p/ vetor (Fatia 3; hoje nulo)           |
| embedding_model         | text?                 | modelo do vetor                                         |
| created_by_id           | text?                 | autor                                                   |
| created_at / updated_at | timestamptz           |                                                         |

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

| Método | Rota             | Papéis                  | Função                                       |
| ------ | ---------------- | ----------------------- | -------------------------------------------- |
| POST   | `/`              | ADMIN, MANAGER          | Criar/reforçar (idempotente por `dedupeKey`) |
| GET    | `/`              | ADMIN, MANAGER, SUPPORT | Listar/buscar (FTS via `q`)                  |
| GET    | `/context`       | ADMIN, MANAGER, SUPPORT | Top-K para contexto da IA                    |
| GET    | `/:id`           | ADMIN, MANAGER, SUPPORT | Detalhe                                      |
| PATCH  | `/:id`           | ADMIN, MANAGER          | Editar / arquivar                            |
| POST   | `/:id/reinforce` | ADMIN, MANAGER          | Reforçar (occurrences++)                     |
| POST   | `/forget`        | ADMIN                   | LGPD — esquecer titular                      |
| GET    | `/export`        | ADMIN                   | LGPD — exportar titular                      |

> Nota de permissão (Fatia 1): leitura liberada a ADMIN/MANAGER/SUPPORT. O acesso
> parcial de SALES "ao próprio cliente" exige amarrar o vínculo usuário↔cliente e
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

| Verificação             | Estado        | Observação                                                                          |
| ----------------------- | ------------- | ----------------------------------------------------------------------------------- |
| `prisma validate`       | ✅ PASS       | schema válido com os modelos novos                                                  |
| `prisma generate`       | ✅            | client regenerado com `AiMemoryItem`/`AiMemoryAccessLog`                            |
| Typecheck (`tsc`)       | ✅            | limpo no módulo; resta 1 erro **pré-existente** no `calendar` (não é desta entrega) |
| ESLint                  | ✅ 0 warnings | no módulo `ai-memory`                                                               |
| Testes unitários (Jest) | ✅ 16 passam  | sanitizer + serviço (dedupe/reforço, LGPD, busca, bloqueios)                        |
| Teste RLS cross-tenant  | ⏸️ gated      | roda com `RUN_RLS_INTEGRATION=1` e **Postgres real** (ambiente do cliente/CI)       |
| Aplicação da migration  | ⏸️ pendente   | exige banco; aplicar em staging/CI antes de produção                                |

**Transparência:** a migration e o isolamento RLS só se validam de ponta a ponta com
um PostgreSQL real, que não existe neste worktree de desenvolvimento. As asserções
estáticas sobre o SQL da migration rodam aqui; o teste de integração cross-tenant
fica gated para o ambiente do Carlos/CI.

---

## 10. Roteiro das próximas fatias

- **Fatia 2 — Ingestão e retenção automáticas (Frente B).** Gerar `SUMMARY` de
  conversas automaticamente; reter/arquivar histórico omnichannel sem apagar; ligar
  o `forget` ao job de expurgo LGPD existente.
- **Fatia 3 — Busca semântica.** Instalar `pgvector`, promover `embedding` para
  `vector`, gerar embeddings e combinar FTS + similaridade (busca híbrida).
- **Fatia 4 — Injeção na IA.** `ai-services` passa a buscar o contexto de memória
  via API e injetá-lo em qualificação, resposta sugerida, resumo e próximos passos.

---

## 11. Checklist de entrega (Fatia 1)

- [x] Spec + modelo de dados documentados (`specs/072-memoria-permanente/`).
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

_Fim do documento — Inova CRM AI · Spec 072 · Fatia 1._
