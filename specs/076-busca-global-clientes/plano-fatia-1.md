# Spec 076 — Plano e tarefas da Fatia 1 (Busca Global de Clientes)

Plan + Tasks do SDD para o PR `feat/076-busca-global-clientes-fatia1`, **empilhado** sobre o
`feat/076-cadastro-cliente-pf-pj` (#106, que traz as 5 colunas de identidade). PR separado,
descrição declara a dependência do #106; rebase na `main` quando o #106 entrar. TDD: puro
primeiro (vermelho→verde), banco em teste _gated_. Commits pequenos. **Sem merge/deploy/publish.**

Contrato autoritativo: [`spec.md`](./spec.md) §6 (6.1–6.7). Esta fatia é só **backend**
(autocomplete de frontend é a Fatia 2).

## Ordem de execução (TDD)

1. **Normalização/classificação da query (puro, vermelho→verde).**
   `backend/src/contacts/contact-search-query.ts` + `.spec.ts`: `buildContactSearchPlan(rawQ, fields)`
   → `{ empty: boolean, terms }` classificando numérico/@/e-mail/nome (§6.2), reusando
   `phoneDigits` de `common/client-data.ts`, gate de tamanho (3; 2 numérico), accent-strip
   (NFD) + lower + colapsa espaço para nome, dígitos para documento/telefone, lower para
   e-mail/instagram, AND por palavra no nome. Cobre critérios §6.7 itens 1–6 no nível de termo.

2. **Matriz de permissão por contexto (puro, vermelho→verde).**
   `backend/src/contacts/contact-search-access.ts` + `.spec.ts`: `SEARCH_CONTEXTS`,
   `contextAllowsRole(context, role)`, `assertContextAccess(context, actor)` (403 genérico),
   `supportNeedsVinculo(context, role)`. Cobre itens 9–11 (papel×contexto) no nível puro.

3. **DTO de query.**
   `backend/src/contacts/dto/contact-search.dto.ts`: `q?` (string, default ''), `context`
   (`@IsEnum`, obrigatório → 400), `fields?` (string CSV; validação fina no service → 400),
   `limit?` (`@Type(Number)`, clamp [1,25] no service, default 10).

4. **Service `searchGlobal`.**
   `ContactsService.searchGlobal(tenantId, query, actor)`: `assertContextAccess` →
   `buildContactSearchPlan` (vazio → `{data:[],limit,truncated:false}`) → SQL raw em
   `prisma.withTenant` (WHERE `tenant_id` + `deleted_at IS NULL` + OR dos campos elegíveis via
   `ILIKE` nas expressões indexadas; ranking `CASE` exato/prefixo/parcial; `ORDER BY` +
   desempate por `id`; `LIMIT limit+1` → `truncated`); vínculo SUPPORT (§6.4.1) por subconsulta
   em `service_orders`; mapear linhas por `presentContact(row, actor, { list:true })` (mascara
   `document`) e projetar `{id,type,name,document,phone,whatsapp,email,instagram,matchedField}`.

5. **Controller `@Get('search')`.**
   `ContactsController`: método `searchGlobal` **antes** de `@Get(':id')`, com
   `@Roles(ADMIN, MANAGER, SALES, SUPPORT)` (SUPER_ADMIN fura o guard; VIEWER → 403 do guard).
   `@CurrentUser()` + `@TenantId()` para o service.

6. **Migration aditiva (extensões + função IMMUTABLE + índices GIN trgm).**
   `backend/prisma/migrations/20270102xxxxxx_busca_global_contatos/migration.sql`:
   `CREATE EXTENSION IF NOT EXISTS pg_trgm/unaccent`; `immutable_unaccent(text)`; 5 índices de
   expressão parciais `WHERE deleted_at IS NULL`. Sem DDL de coluna, sem backfill. Schema Prisma
   **intacto**. Teste de texto da migration (`contact-busca-global.spec.ts`): afirma extensões,
   função IMMUTABLE, índices trgm por campo, ausência de DROP/coluna, RLS herdada.

7. **Integração _gated_ (banco real).**
   No mesmo `contact-busca-global.spec.ts` (ou `.rls.spec.ts`), `describe.skip` sem
   `RUN_RLS_INTEGRATION=1`: semeia fixtures (PF/PJ, telefones, instagram), cobre §6.7 itens
   1–4, 7, 8, 12, 13, 15, 16; e um _smoke_ de performance (17) com nota de que o p95 com ~11k é
   medido pelo Carlos/CI com volume equivalente (comando/saída no relatório do PR).

8. **Gate.**
   `prettier` nos arquivos tocados → `eslint` → `tsc --noEmit` → `jest` (contacts + common) →
   `npm run gate`. Provar vermelho pré-existente (`calendar/field-photo-upload.spec.ts:454`)
   como anterior ao PR.

## Arquivos previstos

| Arquivo                                                              | Ação                                           |
| -------------------------------------------------------------------- | ---------------------------------------------- |
| `backend/src/contacts/contact-search-query.ts` (+ `.spec.ts`)        | novo — normalização/classificação pura         |
| `backend/src/contacts/contact-search-access.ts` (+ `.spec.ts`)       | novo — matriz de permissão pura                |
| `backend/src/contacts/dto/contact-search.dto.ts`                     | novo — DTO de query                            |
| `backend/src/contacts/contacts.service.ts`                           | + `searchGlobal` (SQL raw + máscara)           |
| `backend/src/contacts/contacts.controller.ts`                        | + `@Get('search')` antes de `:id`              |
| `backend/prisma/migrations/<ts>_busca_global_contatos/migration.sql` | novo — extensões + função + índices            |
| `backend/src/contacts/contact-busca-global.spec.ts`                  | novo — texto da migration + integração _gated_ |
| `specs/076-busca-global-clientes/*`                                  | esta spec (§6 consolidado) + este plano        |

## Riscos / pontos de atenção

- **Extensões `pg_trgm`/`unaccent`:** precisam ser criáveis pelo dono do banco. Postgres
  self-hosted do Carlos permite; guardar `IF NOT EXISTS` e documentar no PR. Se o ambiente
  recusar `CREATE EXTENSION`, é decisão de infra (não de código) — sinalizar no PR.
- **`immutable_unaccent`:** `unaccent` é STABLE; o wrapper marcado IMMUTABLE (padrão conhecido)
  permite indexar. Usar nas MESMAS expressões da query para o planner usar o índice.
- **Ordenação/limite na query:** nunca buscar tudo e ordenar em memória (viola §6.5).
- **Vínculo SUPPORT:** espelho de `service-orders.service#findAll` (`assignedToId = sub`). Se a
  regra vigente mudar, reespelhar. `Conversation` não tem responsável → `support` usa o vínculo por OS.
- **Rota `search` antes de `:id`** senão vira `GET /contacts/:id` com `id='search'`.
- **Sem auditoria em GET:** confirmar que o interceptor de auditoria não grava em leitura (§6.7 item 16).

## Definition of Done (Fatia 1)

§6.7 (1–17) verde — itens de banco/performance provados em Postgres real pelo Carlos/CI
(`RUN_RLS_INTEGRATION=1` + volume), puros verdes na suíte; gate PASS; PR aberto **sem
merge/deploy**, com relatório de evidências e a dependência do #106 declarada.
