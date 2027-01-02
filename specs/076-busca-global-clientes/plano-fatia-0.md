# Spec 076 — Plano e tarefas da Fatia 0 (cadastro de cliente PF/PJ)

Plan + Tasks do SDD para o PR `feat/076-cadastro-cliente-pf-pj`. TDD: teste vermelho → código
→ verde. Commits pequenos. Sem merge/deploy. **Só inicia a implementação pesada após o
OK de Carlos + Ipê ao [`spec.md`](./spec.md) e ao [`modelo-de-dados.md`](./modelo-de-dados.md).**

## Ordem de execução (TDD)

1. **Normalização/validação pura (vermelho→verde).**
   `backend/src/contacts/contact-identity.ts` + `contact-identity.spec.ts`:
   `normalizeContactIdentity(dto, current?)` (onde `current` = tipo **e** documento atuais)
   reusando `common/client-data.ts`
   (`isValidCpf/isValidCnpj/formatDocument/isValidPhone/isValidWhatsapp/formatPhone`) + regra
   nova de `instagram` (strip `@`, lower, trim) + revalidação da troca de tipo no PATCH
   (só o tipo muda e o documento atual fica incompatível → 400). Cobre critérios §5 itens 1–6.

2. **Schema + client Prisma.**
   Editar `backend/prisma/schema.prisma` (model `Contact`, §2 do modelo-de-dados).
   Regerar client: `node backend/scripts/prisma-generate.mjs`. `prisma validate`.

3. **Migration aditiva + RLS.**
   Criar `backend/prisma/migrations/<ts>_cadastro_cliente_pf_pj/migration.sql` (sketch §3).
   Conferir contra o diff gerado pelo Prisma a partir do schema (igual + grant defensivo).

4. **DTO.**
   Estender `CreateContactDto`/`UpdateContactDto` (`dto/contact.dto.ts`) com `personType`,
   `document`, `instagram`, `phoneSecondary`, `whatsapp` (todos `@IsOptional`). Validação fina
   fica no service via `normalizeContactIdentity` (erro de formato = 400).

5. **Service.**
   `ContactsService.createIdempotent`/`update` chamam `normalizeContactIdentity` antes de
   gravar; no `update` passam o `current` (tipo **e** documento atuais) para casar PF/PJ↔doc
   nos dois sentidos, como `normalizeClientData` faz. Idempotência intacta (núcleo spec 061;
   identidade entra no payload/fingerprint de criação).

6. **Máscara na ficha por papel.**
   Presenter novo `contact-presenter.ts` + predicado `canSeeFullClientDocument`
   (SUPER_ADMIN/ADMIN/MANAGER) em `common/document-access.ts`. `findOne` mascara **só o
   `document`** para **SALES/SUPPORT/VIEWER**; completo só SUPER_ADMIN/ADMIN/MANAGER. `findAll`
   e `POST /contacts/search` **sempre** mascaram o documento. Usar `maskDocument`.
   `whatsapp`/`phoneSecondary`/`instagram` **permanecem visíveis** (decisão final de Carlos).
   Passar o `@CurrentUser()` (Actor) do controller ao service, como a 072 faz. **Não** alterar
   `isCommercial`/presenter da proposta. Teste do presenter cobrindo §5 itens 7–8.

7. **Teste de RLS cross-tenant (gated).**
   `contact-cadastro-rls.spec.ts` (modelo-de-dados §4), `skip` sem `RUN_RLS_INTEGRATION=1`.

8. **Gate.**
   `npm run format:check` / lint nos arquivos tocados → `npx tsc --noEmit` (backend) →
   `prisma validate` → `jest` (contacts + suíte relevante) → `npm run gate`. Provar vermelhos
   pré-existentes (ex. `calendar/field-photo-upload.spec.ts:454`) como anteriores ao PR.

## Arquivos previstos

| Arquivo                                                               | Ação                                         |
| --------------------------------------------------------------------- | -------------------------------------------- |
| `backend/src/contacts/contact-identity.ts`                            | novo (normalização pura)                     |
| `backend/src/contacts/contact-identity.spec.ts`                       | novo (TDD)                                   |
| `backend/prisma/schema.prisma`                                        | +5 campos em `Contact`                       |
| `backend/prisma/migrations/<ts>_cadastro_cliente_pf_pj/migration.sql` | novo (aditivo)                               |
| `backend/src/contacts/dto/contact.dto.ts`                             | +5 campos opcionais                          |
| `backend/src/contacts/contacts.service.ts`                            | normalização na escrita + máscara na leitura |
| `backend/src/contacts/contacts.controller.ts`                         | passar papel para máscara (se preciso)       |
| `backend/src/contacts/contacts.service.spec.ts` (ou novo)             | máscara por papel + gravação                 |
| `backend/src/contacts/contact-cadastro-rls.spec.ts`                   | novo (gated)                                 |
| `specs/076-busca-global-clientes/*`                                   | esta spec                                    |

## Riscos / pontos de atenção

- **Máscara exige o papel no service.** Hoje `findAll`/`findOne` não recebem o papel; será
  preciso propagar `@CurrentUser()`/role. Mudança pequena, mas toca assinatura — manter
  compatibilidade (parâmetro opcional; sem papel ⇒ mascarado, fail-safe).
- **Grant de coluna.** Se algum grant em `contacts` for por coluna (não por tabela), colunas
  novas não herdam; o grant defensivo da migration cobre. Confirmar no ambiente do Carlos.
- **Enum DB `ClientType`** já existe; a migration **não** recria (só referencia).
- **Não** mexer em `whatsappExternalId` (jid de canal) nem na identidade Telegram.

## Definition of Done (Fatia 0)

§5 da spec inteiro verde (com a prova de RLS rodada em Postgres real pelo Carlos/CI),
gate PASS, PR aberto **sem merge/deploy**, relatório de evidências no PR. Só então a Fatia 1.
