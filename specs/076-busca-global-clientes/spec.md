# Spec 076 — Busca Global de Clientes (com autocomplete)

> **Status:** DRAFT para revisão de Carlos + Ipê **antes da implementação pesada**.
> **Autor:** agente de dev (sessão Claude Code, 2027-01-01). Base: main `97d4ce8`.
> **Regra do método:** SDD (Specify→Plan→Tasks→Implement+Gate). Esta spec é escrita
> **antes** de qualquer código, como manda o processo. Nada de merge/deploy/publish.

## 1. Problema e objetivo

Hoje cada tela que precisa achar um cliente (relatórios, financeiro, propostas, OS,
atendimento/SLA) repete sua própria busca ou obriga o usuário a saber em que módulo
procurar. O objetivo é **uma única Busca Global de Clientes**, com autocomplete, que
qualquer módulo consome pelo mesmo endpoint e que devolve só o necessário para
identificar e selecionar a pessoa/empresa — sem vazar dado sensível nem cruzar tenant.

A busca **reutiliza o cadastro de identidade existente como fonte única** — não cria
cadastro paralelo nem uma segunda busca por módulo.

## 2. Divergência spec-original × código real (resolvida) — leia antes de tudo

O prompt original desta feature assumia um **cadastro único de "clientes" PF/PJ completo
(atribuído ao PR #95)** com `document` (CPF/CNPJ), `instagram`, tipo PF/PJ, telefone
secundário e `whatsapp`. **O código real em `main` não tem isso.** Evidência (lida direto
do repo):

- **Não existe model `Customer`/`Client`/`Cliente`.** A identidade é `Contact` (+ `Company`).
- **`Contact`** (`backend/prisma/schema.prisma:567`): `name, email, phone,
whatsappExternalId` (jid/wa_id da Evolution — **não** é o telefone digitado),
  `telegramExternalId, telegramUsername, title, companyId, customFields`. **Sem** `document`/CPF,
  **sem** `instagram`, **sem** tipo PF/PJ, **sem** telefone secundário.
- **`Company`** (`schema.prisma:537`): `name, document` (CNPJ), `website, industry`.
  **Sem** phone/email/instagram.
- **PR #95 = Spec 072** ("dados do cliente PF/PJ na **proposta**", merged 2026-12-29)
  lista, no próprio corpo, **"Cadastro PF/PJ em Company/Contact" como _fora de escopo_**.
  Ele só criou **snapshot congelado** na Proposta/OS (`client_type, client_document,
client_phone, client_whatsapp, client_email` — `schema.prisma:1086-1092`), que **não** é
  cadastro reutilizável.

**Decisão de Carlos (2027-01-01):** Opção A — **fazer antes a Fatia 0 que estende o
cadastro PF/PJ** (campos que faltam) e só então a Fatia 1 da busca. Esta spec incorpora
essa decisão.

## 3. Escopo da feature (em fatias — um PR por fatia)

| Fatia | Entrega                                                                                                                                                                                                                                                                                                                                                                  | PR                                      |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| **0** | **Estender o cadastro de cliente PF/PJ** em `Contact`: `personType` (PF/PJ), `document` (CPF/CNPJ validado), `instagram`, `phoneSecondary`, `whatsapp` (telefone real, distinto do jid). Migration aditiva + RLS preservada + teste cross-tenant; validação no backend reusando `common/client-data.ts`; máscara de documento; DTO. **Esta é a fatia em implementação.** | `feat/076-cadastro-cliente-pf-pj`       |
| **1** | Núcleo backend da busca: `GET /contacts/search` (§4 normalização, §5 contrato, §7 permissões por contexto, §8 1–16 + performance).                                                                                                                                                                                                                                       | `feat/076-busca-global-clientes-fatia1` |
| 2     | Componente de autocomplete (frontend)                                                                                                                                                                                                                                                                                                                                    | —                                       |
| 3–6   | Integração por módulo (relatórios, financeiro, propostas/OS, atendimento/SLA)                                                                                                                                                                                                                                                                                            | —                                       |

Fora de escopo de **toda** a feature: busca por endereço/cidade/UF/tags/observações/texto
livre; busca multientidade; criação rápida de contato; dedupe/saneamento;
"recentes/mais usados"; mudança nas regras de permissão vigentes (a busca **espelha**).

## 4. Fatia 0 — cadastro de cliente PF/PJ (ESCOPO DESTE PR)

### 4.1 Decisão de modelo de dados (ponto-chave para revisão)

**Recomendado — `Contact` é o cadastro unificado de cliente (PF e PJ no mesmo registro).**
Acrescentar a `Contact`: `personType` (PF/PJ), `document` (CPF quando PF, CNPJ quando PJ),
`instagram`, `phoneSecondary`, `whatsapp`. `Company` permanece como **agrupador
organizacional** (razão social + CNPJ + site + setor), sem alteração; um `Contact` segue
podendo se ligar a uma `Company` por `companyId`.

Por que `Contact` unificado e não "PF em Contact, PJ em Company":

- O contrato do endpoint é **um só** `GET /contacts/search` e a resposta tem **um** registro
  com `type`, `document`, `phone`, `whatsapp`, `email`, `instagram`. `Company` hoje não tem
  phone/email/whatsapp/instagram — modelar PJ em `Company` obrigaria a duplicar quase todos
  esses campos lá, virando um cadastro-sombra.
- O **snapshot da Spec 072 já trata "o cliente" como um único registro PF ou PJ** com um
  documento (`client_type` + `client_document`). Fatia 0 só promove esse mesmo conceito,
  que hoje vive congelado na proposta, para o cadastro vivo.
- Mantém **uma única tabela pesquisável** (`contacts`) → um endpoint, ordenação/limite/
  truncamento simples, sem `UNION` entre tabelas.

**Alternativa (não recomendada):** PF em `Contact`, PJ em `Company`, busca em união das duas
tabelas. Mantém o CNPJ só em `Company` (sem redundância), mas exige adicionar
phone/whatsapp/email/instagram em `Company` e uma busca sobre duas entidades — mais
complexo em performance, ordenação e paginação, e mais distante do modelo do snapshot.

> **Decisão Carlos (2027-01-01):** `Contact` unificado. **Confirmado.**

### 4.2 Campos novos em `Contact`

| Campo (Prisma)   | Coluna            | Tipo                                         | Observação                                                                                                                                                              |
| ---------------- | ----------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `personType`     | `person_type`     | `ClientType?` (PF/PJ, enum **já existente**) | nulo em legado; UI passa a exigir no cadastro novo. Não obrigatório no DB (migration aditiva e segura).                                                                 |
| `document`       | `document`        | `String?`                                    | CPF (PF) ou CNPJ (PJ), **guardado formatado** (como o snapshot, via `formatDocument`). Validação por `personType` no backend.                                           |
| `instagram`      | `instagram`       | `String?`                                    | handle sem `@`, minúsculas, trim (normalizado na escrita).                                                                                                              |
| `phoneSecondary` | `phone_secondary` | `String?`                                    | telefone secundário, validado+formatado.                                                                                                                                |
| `whatsapp`       | `whatsapp`        | `String?`                                    | **telefone de WhatsApp real** (celular DDD+9), distinto de `whatsappExternalId` (que é o jid/wa_id técnico da Evolution e continua existindo para roteamento de canal). |

`@@unique([tenantId, document])`? **Não nesta fatia** — há legado sem documento e possível
repetição histórica; dedupe/saneamento é explicitamente fora de escopo. Pode vir em fatia
futura após limpeza.

> **Decisão Carlos (2027-01-01):** adiar a unicidade; dedupe é tarefa futura. **Confirmado.**

### 4.3 Validação (backend, reusando `common/client-data.ts`)

- `document`: PF→`isValidCpf`, PJ→`isValidCnpj` (numérico e alfanumérico), senão 400.
  Sem `personType` definido, aceita CPF **ou** CNPJ válido. Reusa `formatDocument`.
- `whatsapp`: `isValidWhatsapp` (celular DDD+9). `phoneSecondary`: `isValidPhone`.
- `instagram`: normalização dedicada (remove `@` inicial, minúsculas, trim); sem validação
  de existência (não chamamos a Meta).
- Campo **incompleto** (nulo) pode salvar; campo **errado** é **400** — mesmo princípio do
  rascunho da 072.
- **Troca de tipo no PATCH (consistência tipo↔documento):** se um PATCH muda `personType`
  (ex. PF→PJ) e **não reenvia** `document`, o documento atual é **revalidado contra o novo
  tipo**; se ficar incompatível (um CPF gravado sob PJ — registro que a criação recusaria) →
  **400**. Para trocar o tipo é preciso reenviar o documento certo ou limpá-lo (`null`); troca
  compatível com o documento atual é aceita e preserva o valor. Implementado em
  `normalizeContactIdentity(dto, current)`, em que `current` leva tipo **e** documento atuais
  (antes só o tipo) — fecha a ação pedida na revisão do PR #106.

#### 4.4 Máscara / LGPD

> **Decisão Carlos (2027-01-01):** regra **mais restritiva** que a 072 — **só ADMIN/MANAGER**
> (e SUPER_ADMIN, que é plataforma e já está acima de ADMIN) veem o `document` **completo**
> na ficha. **SALES** passa a ver **mascarado** também. **Confirmado.**

- `document` **e** `whatsapp` (telefone de WhatsApp real) **completos** só na **ficha**
  (`GET /contacts/:id`) e só para **SUPER_ADMIN / ADMIN / MANAGER**. Para **SALES, SUPPORT,
  VIEWER** (e público) a ficha devolve os dois **mascarados** (`maskDocument` / `maskPhone`).
  Listagem (`GET /contacts`), a busca avançada (`POST /contacts/search`) e a Busca Global
  (Fatia 1) **sempre** mascaram ambos, para qualquer papel.
- Implementado pelo **presenter** (`contact-presenter.ts`) com o predicado
  `canSeeFullClientDocument` (SUPER_ADMIN/ADMIN/MANAGER) em `common/document-access.ts` —
  **distinto** de `isCommercial` (que inclui SALES e continua servindo a proposta/OS). O mesmo
  predicado governa `document` e `whatsapp` num **único caminho** (sem rota nova).
- **Não altera a Spec 072.** No detalhe da proposta/OS, SALES continua vendo o documento do
  cliente completo (regra vigente daquele snapshot). A ficha do contato é uma **superfície
  nova** para um **campo novo** (`Contact.document`), então **não há mudança de comportamento
  existente** — a regra mais restritiva nasce só para o campo novo. Este contraste
  (contato mais restritivo que proposta) fica **documentado no PR**, conforme pedido de Carlos.
- **Decisão Carlos (revisão do PR #106, 2027-01-01):** **mascarar também o `whatsapp`**
  (celular real), espelhando exatamente a regra do `document` (mesmo predicado, mesmos papéis,
  sempre mascarado em lista/busca, fail-safe sem ator). `phoneSecondary` e `instagram`
  **seguem visíveis** (decisão dele: por ora só o WhatsApp). Helper novo `maskPhone`
  (`common/client-data.ts`, com teste) mantém DDD e os 2 últimos dígitos (ex. `(31) 9****-**88`).

### 4.5 Migration (aditiva, RLS preservada)

Padrão idêntico ao da Spec 072 (provado em prod):

- Reusa o enum **`"ClientType"`** existente (não recriar).
- `ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS ...` para os 5 campos — **aditivo e
  anulável**, linhas existentes intactas.
- `contacts` **já tem** `tenant_isolation` RLS (ENABLE+FORCE, USING+WITH CHECK em
  `app.tenant_id` — migration `20260720050000_tenant_rls`). Colunas novas **herdam** a
  política; grants de tabela a `crm_app` cobrem colunas futuras. Migration confirma grant
  defensivamente se necessário. **Sem tabela nova, sem policy nova.**
- **Backfill:** **sem backfill automático na Fatia 0** — campos nascem nulos, preenchidos por
  uso/edição. Nada de importar do snapshot da proposta/OS (o "cliente" da proposta pode não
  ser o contato vinculado).

> **Decisão Carlos (2027-01-01):** sem backfill. **Confirmado.**

### 4.6 Impacto / compatibilidade

- Colunas nulas e aditivas ⇒ **nenhuma quebra** em leitura/escrita atuais de `contacts`.
- `CreateContactDto`/`UpdateContactDto` ganham os campos **opcionais** + validação; quem não
  envia continua funcionando.
- Rotas de `ContactsController` **não mudam** (create/update já existem); os campos novos
  fluem por elas.
- `whatsappExternalId` (jid) **não** é tocado — segue sendo identidade técnica de canal.

## 5. Critérios de aceite — Fatia 0 (todos com teste automatizado)

1. Criar/editar contato PF com CPF válido grava formatado; CPF inválido → 400.
2. Criar/editar contato PJ com CNPJ válido (numérico e alfanumérico) grava; inválido → 400.
3. `whatsapp` não-celular → 400; `phoneSecondary` inválido → 400; válidos gravam formatados.
4. `instagram` `@TiInova`/`TiInova`/` tiinova` normaliza para `tiinova`.
5. Campo ausente (nulo) salva sem erro (incompleto pode; errado não).
6. **Troca de tipo no PATCH:** mudar `personType` (PF→PJ) **sem reenviar** `document`, com o
   documento atual incompatível com o novo tipo → **400**; reenviar o documento certo ou
   limpá-lo (`null`) é aceito; troca compatível preserva o documento.
7. Ficha (`GET /contacts/:id`): SUPER_ADMIN/ADMIN/MANAGER veem `document` **e** `whatsapp`
   completos; **SALES**, SUPPORT e VIEWER veem **ambos mascarados** (decisão de Carlos, mais
   restritiva que a 072). `phoneSecondary`/`instagram` seguem visíveis.
8. Listagem (`GET /contacts`) e busca avançada (`POST /contacts/search`) devolvem `document`
   **e** `whatsapp` mascarados para **todos** os papéis; `maskPhone` mantém DDD + 2 últimos.
9. Migration aplica de forma idempotente; **teste cross-tenant** prova que tenant A não lê/grava
   os campos novos de tenant B (RLS), rodável com Postgres real (`RUN_RLS_INTEGRATION=1`).
10. Build, typecheck, lint/format e `npm run gate` verdes; suíte de `contacts` verde; vermelhos
    pré-existentes (ex. `calendar/field-photo-upload.spec.ts:454`) provados como anteriores a este PR.

## 6. Contrato da Fatia 1 (referência; **não** implementado neste PR)

Resumo para alinhamento (detalhe completo será consolidado na spec antes da Fatia 1):
`GET /contacts/search?q=&fields=&context=&limit=` — endpoint único; `context` obrigatório
(`reports|finance|proposals|service_orders|support`); normalização §4 reusando
`client-data.ts`; resposta `{ data:[{id,type,name,document(mascarado),phone,whatsapp,email,
instagram,matchedField}], limit, truncated }`; permissões por contexto espelhando o teto
vigente (finance = ADMIN/MANAGER; proposals +SALES; service_orders/support +SALES+SUPPORT
com vínculo; reports +SALES); 403 genérico; leitura pura sem auditoria; p95<300ms com ~11k
contatos via coluna normalizada + índice por tenant (pg_trgm/btree — decidir na Fatia 1).

> **Nota de segurança para a Fatia 1 (revisão do PR #106):** hoje `document` **não** está no
> allowlist do filter-engine (`id,name,email,phone,companyId,createdAt,updatedAt`), então a
> busca avançada já bloqueia sondagem por documento. Quando a busca por documento entrar na
> Fatia 1, `document` terá de ir ao allowlist — e a **sondagem por valor exato** (confirmar um
> CPF/CNPJ observando se volta linha) vira risco real: tratar (ex. igualdade por documento só
> para quem vê o valor completo). Deixar explícito no plano da Fatia 1.

## 7. Princípios do projeto respeitados

Tenant-first + RLS (mesma migration); backend é a fonte da regra; `@Roles` nasce fechada
(spec 048); auditoria só em escrita (GET não audita); `Decimal` não se aplica aqui; FTS
`to_tsvector('portuguese')` para nome na Fatia 1 (princípio 7), com coluna normalizada para
documento/telefone/handle (autocomplete por prefixo de dígito não é FTS). Quality Gate é
hard-stop antes de DONE.
