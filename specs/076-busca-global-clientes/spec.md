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
| **1** | Núcleo backend da busca: `GET /contacts/search` — contrato, normalização, matriz de permissão por contexto e critérios de aceite **consolidados no §6** desta spec. **Fatia em implementação** (empilhada no #106).                                                                                                                                                      | `feat/076-busca-global-clientes-fatia1` |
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

- `document` **completo** só na **ficha** (`GET /contacts/:id`) e só para **SUPER_ADMIN /
  ADMIN / MANAGER**. Para **SALES, SUPPORT, VIEWER** (e público) a ficha devolve `document`
  **mascarado** (`maskDocument`). Listagem (`GET /contacts`), a busca avançada
  (`POST /contacts/search`) e a Busca Global (Fatia 1) **sempre** mascaram o documento, para
  qualquer papel.
- Implementado por um **presenter novo** (`contact-presenter.ts`) com um predicado novo
  `canSeeFullClientDocument` (SUPER_ADMIN/ADMIN/MANAGER) em `common/document-access.ts` —
  **distinto** de `isCommercial` (que inclui SALES e continua servindo a proposta/OS).
- **Não altera a Spec 072.** No detalhe da proposta/OS, SALES continua vendo o documento do
  cliente completo (regra vigente daquele snapshot). A ficha do contato é uma **superfície
  nova** para um **campo novo** (`Contact.document`), então **não há mudança de comportamento
  existente** — a regra mais restritiva nasce só para o campo novo. Este contraste
  (contato mais restritivo que proposta) fica **documentado no PR**, conforme pedido de Carlos.
- **Decisão final de Carlos (revisão do PR #106, 2027-01-01):** **só o `document` é
  mascarado.** Os demais campos novos — `whatsapp` (telefone de WhatsApp real),
  `phoneSecondary` e `instagram` — **permanecem visíveis** para todos os papéis, na ficha e em
  lista/busca (já aparecem nas telas de contato hoje). Chegou-se a cogitar mascarar o `whatsapp`
  espelhando o `document`, mas a decisão final é **mantê-lo visível** (nenhum helper de máscara
  de telefone é usado na Fatia 0).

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
7. Ficha (`GET /contacts/:id`): SUPER_ADMIN/ADMIN/MANAGER veem documento completo; **SALES**,
   SUPPORT e VIEWER veem **mascarado** (decisão de Carlos, mais restritiva que a 072). `whatsapp`,
   `phoneSecondary` e `instagram` **permanecem visíveis** para todos os papéis (decisão final).
8. Listagem (`GET /contacts`) e busca avançada (`POST /contacts/search`) devolvem **o documento**
   mascarado para **todos** os papéis; `whatsapp`/`phoneSecondary`/`instagram` seguem visíveis.
9. Migration aplica de forma idempotente; **teste cross-tenant** prova que tenant A não lê/grava
   os campos novos de tenant B (RLS), rodável com Postgres real (`RUN_RLS_INTEGRATION=1`).
10. Build, typecheck, lint/format e `npm run gate` verdes; suíte de `contacts` verde; vermelhos
    pré-existentes (ex. `calendar/field-photo-upload.spec.ts:454`) provados como anteriores a este PR.

## 6. Fatia 1 — Busca Global de Clientes (ESCOPO DO PR `feat/076-busca-global-clientes-fatia1`)

Spec autoritativa consolidada a partir do prompt original da Fatia 1 (decisão de Carlos +
sessão de revisão, 2027-01-02). PR **empilhado** sobre o `feat/076-cadastro-cliente-pf-pj`
(#106, que traz as 5 colunas de identidade); descrição do PR declara a dependência; rebase
na `main` quando o #106 entrar. **Sem merge/deploy/publish.**

### 6.1 Endpoint e parâmetros

`GET /contacts/search?q=&fields=&context=&limit=` — **endpoint único** que todos os módulos
consomem (`ContactsService.searchGlobal`). Declarado **antes** de `@Get(':id')` (senão `search`
cai na rota `:id`). Coexiste com o `POST /contacts/search` (filtro avançado) já existente.

| Param     | Regra                                                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `q`       | Texto cru. Após normalizar: **mín. 3 chars** (**2** se numérico puro). Abaixo / vazio / só formatação → **200 com `data:[]`** (nunca lista tudo). |
| `fields`  | Opcional. CSV ⊆ `name,document,email,phone,instagram`. Ausente = todos. Token fora do enum → **400**.                                             |
| `context` | **Obrigatório**: `reports\|finance\|proposals\|service_orders\|support`. Ausente/inválido → **400**.                                              |
| `limit`   | Opcional. Padrão **10**, mín **1**, máx **25**. Acima de 25 → **limita a 25** (não é erro). Limite aplicado **na query**, não em memória.         |

### 6.2 Normalização da query (funções puras no backend, reusando `common/client-data.ts`)

- **Nome/razão/fantasia:** `trim`, colapsa espaços, **accent-insensitive**; parcial **por
  palavra**; 2+ palavras = **AND** de todas.
- **CPF:** só dígitos; parcial por trecho (**mín. 3 dígitos**).
- **CNPJ:** só dígitos; parcial por trecho (mín. 3). O tipo PF/PJ vem do **cadastro**, não do termo.
- **Telefone/WhatsApp:** só dígitos; remove `+`, DDI `55` inicial, DDD e máscara; parcial por
  trecho (mín. 3); casa contra **telefone principal, secundário E whatsapp**.
- **E-mail:** `trim`, minúsculas; parcial (contém).
- **Instagram:** remove `@` inicial, minúsculas, `trim`; parcial (contém) sobre o handle.
- **Classificação do termo:** numérico puro → CPF/CNPJ/telefone; `@` no meio → e-mail; começa
  com `@` → instagram; demais → nome **+ reserva** e-mail/instagram. `fields` pode restringir.
- **Gerais:** vazio / só formatação → `data:[]` (nunca lista todos). Nada de outro tenant — nem
  em contagem, ordenação ou tempo observável. **Ordenação:** (1) exato (2) prefixo (3) parcial
  (4) alfabético; desempate estável por `id`.

### 6.3 Resposta (200)

```jsonc
{ "data": [ { "id", "type" /*PF|PJ*/, "name", "document" /*SEMPRE mascarado*/,
              "phone", "whatsapp", "email", "instagram", "matchedField" } ],
  "limit", "truncated" }
```

- `document` **SEMPRE mascarado** (`maskDocument` via `presentContact(..., { list:true })`),
  qualquer contexto/papel — completo só na ficha (`GET /contacts/:id`, regra da Fatia 0).
- `matchedField ∈ name|document|email|phone|instagram` (whatsapp casa como `phone`).
- `truncated=true` quando há mais que `limit` (sem expor total). Campos vazios → `null`. **Só**
  esses campos (sem endereço, sem financeiro, sem documento completo).
- **Erros:** `401` sem auth; `403` papel sem permissão no `context` (corpo genérico, **sem**
  lista/contagem/indício); `400` `context`/`fields` inválido; `200` termo curto/formatação
  (`data:[]`); `500` padrão.

### 6.4 Permissões por `context` (backend; rota nasce fechada — spec 048)

| `context`        | Papéis permitidos                           | Negados                | Vínculo                                                                     |
| ---------------- | ------------------------------------------- | ---------------------- | --------------------------------------------------------------------------- |
| `finance`        | SUPER_ADMIN, ADMIN, MANAGER                 | SALES, SUPPORT, VIEWER | — (espelha o teto do financeiro, Spec 071)                                  |
| `proposals`      | SUPER_ADMIN, ADMIN, MANAGER, SALES          | SUPPORT, VIEWER        | —                                                                           |
| `reports`        | SUPER_ADMIN, ADMIN, MANAGER, SALES          | SUPPORT, VIEWER        | SALES: carteira **só se for a regra vigente** (hoje **não é** → sem escopo) |
| `service_orders` | SUPER_ADMIN, ADMIN, MANAGER, SALES, SUPPORT | VIEWER                 | **SUPPORT:** só clientes vinculados às OS atribuídas a ele                  |
| `support` (SLA)  | SUPER_ADMIN, ADMIN, MANAGER, SALES, SUPPORT | VIEWER                 | **SUPPORT:** mesma restrição de `service_orders`                            |

- Negação = **403 genérico** idêntico exista ou não resultado (confere permissão **antes** da
  query). `VIEWER` negado em **todos** os contextos (autocomplete é ferramenta comercial/ops,
  mais restritiva que a leitura de propostas). Override granular **não fura** o teto; negado é
  403 mesmo com termo exato. Nenhum papel recebe documento completo/endereço/financeiro.
- **Gate da rota (`@Roles`):** união dos papéis que podem em **algum** contexto — `ADMIN,
MANAGER, SALES, SUPPORT` (SUPER_ADMIN fura o guard; VIEWER fora → 403 do guard em todo
  contexto). O teto **por contexto** (ex. SALES em `finance`) é aplicado no service → 403.

#### 6.4.1 Vínculo do SUPPORT — **espelho da regra vigente** (confirmado no código)

A regra vigente existe: `service-orders.service.ts#findAll` força, para SUPPORT,
`assignedToId = actor.sub` ("o técnico só enxerga a própria fila"). A busca **espelha** isso:
SUPPORT em `service_orders`/`support` só acha contatos que sejam `contactId` de alguma
`ServiceOrder` do tenant com `assignedToId = actor.sub`. `Conversation` **não tem** campo de
responsável no schema — por isso o `support` reutiliza o mesmo vínculo por OS (decisão registrada).
`reports`/SALES **não** tem regra de carteira vigente (relatórios são tenant-scoped) → **sem**
escopo extra para SALES. _(Se alguma dessas regras vigentes mudar, a busca deve reespelhar.)_

### 6.5 Performance, índices e migration

- Alvo: **~11k contatos, p95 < 300 ms**, sem varredura que degrade.
- **Estratégia (decisão da Fatia 1):** **índices de expressão GIN `pg_trgm`** para casamento
  parcial acento-insensível, **sem colunas novas** na tabela (schema Prisma intacto; linhas
  existentes cobertas na hora do `CREATE INDEX`). Extensões `pg_trgm` e `unaccent` +
  `immutable_unaccent(text)` (wrapper IMMUTABLE do `unaccent`, padrão conhecido) para indexar
  o nome. Índices parciais `WHERE deleted_at IS NULL` sobre: `lower(immutable_unaccent(name))`,
  dígitos de `document`, `lower(email)`, dígitos de `phone|phone_secondary|whatsapp`,
  `lower(instagram)`. Match via `ILIKE` parametrizado (trgm-acelerado); ranking exato/prefixo/
  parcial por `CASE` e `LIMIT` na própria query (`limit+1` detecta `truncated`).
- Migration aditiva: **só extensões + função IMMUTABLE + índices** (sem DDL de coluna, sem
  backfill). `contacts` já tem RLS `tenant_isolation` (migration `20260720050000_tenant_rls`);
  toda a busca roda em `prisma.withTenant(tenantId, …)` com `WHERE tenant_id = $tenant` (mesmo
  padrão de `common/full-text-search.ts`). **Requisito de ambiente:** as extensões precisam ser
  criáveis pelo dono do banco (Postgres self-hosted do Carlos) — documentado no PR.

### 6.6 Segurança — sondagem por documento (supera o item 3 da revisão do PR #106)

A revisão do #106 cogitou restringir o casamento por documento a quem vê o valor completo. A
spec autoritativa **reverte** isso: o **critério 2 exige** que a busca por trecho de CPF/CNPJ
(mín. 3 dígitos) funcione para **todos os papéis permitidos no contexto**, com o `document`
**mascarado na resposta**. O risco de sondagem por valor exato já está tratado pelo **desenho**:
(i) o **portão por `context`** limita _quem_ busca; (ii) a resposta **sempre mascara** o
`document` (nunca confirma um valor exato de volta). Portanto **não** se restringe o casamento
por documento por papel. _(O `document` não usa o allowlist do filter-engine — a Busca Global é
um caminho próprio, separado do `POST /contacts/search`.)_

### 6.7 Critérios de aceite — Fatia 1 (§8 1–16 + performance = 17)

Fixtures sempre (nunca dado real). Comportamento de banco em teste de integração _gated_
(`RUN_RLS_INTEGRATION=1`, como a Fatia 0); normalização e matriz de permissão em testes puros.

1. "joao silva" / "joão silva" / "Silva, João" acham "João da Silva".
2. "123456" / "123.456" / "456789" acham o dono do CPF; idem CNPJ com/sem máscara — para **todos** os papéis permitidos, com `document` mascarado.
3. "31997840377" / "(31) 99784-0377" / "+55 31 99784-0377" / "9784" acham o dono do telefone/WhatsApp.
4. "@tiinova" / "tiinova" / "tii" acham o Instagram; "MARIA@" acha o e-mail.
5. Termo 1–2 chars não numérico / vazio / só formatação → **200** com `data:[]`.
6. `fields=document`: termo que só casa no nome **não** retorna.
7. `limit` padrão 10; 25 respeitado; 100 → máx 25 e `truncated` correto.
8. Ordenação exato > prefixo > parcial > alfabético, estável por `id`.
9. `context=finance` com SALES/SUPPORT/VIEWER → **403** sem nenhum dado, mesmo com nome exato existente.
10. Os mesmos papéis negados em `finance` buscam normal onde são permitidos (SALES em `proposals`).
11. `context` ausente/inválido → **400**; sem token → **401**.
12. Tenant A buscando dado exato de contato do tenant B → **200** `data:[]` (nunca o contato, nunca erro revelador).
13. SUPPORT em `service_orders`/`support` **não** acha cliente sem vínculo e **acha** o vinculado.
14. Nenhuma resposta traz CPF/CNPJ completo / endereço / financeiro (formato mascarado).
15. Repetir o GET 3× → idêntico (ids/ordem) e **não** altera contagens (contatos/propostas/OS/lançamentos/atendimentos).
16. A busca **não** cria auditoria nem altera `updated_at`.
17. p95 < 300 ms com ~11k semeados; estratégia + índices no relatório com comando/saída.

> Os itens 17–19 do prompt original (autocomplete no front e integrações por módulo) são as
> Fatias 2–6 — **fora** deste PR.

## 7. Princípios do projeto respeitados

Tenant-first + RLS (mesma migration); backend é a fonte da regra; `@Roles` nasce fechada
(spec 048); auditoria só em escrita (GET não audita); `Decimal` não se aplica aqui. A Busca
Global (Fatia 1) é **autocomplete por trecho** (prefixo/substring acento-insensível), não FTS
por palavra inteira: usa índices de expressão **GIN `pg_trgm`** + `unaccent` para nome/e-mail/
instagram e dígitos para documento/telefone (§6.5), separada do `POST /contacts/search`. Quality
Gate é hard-stop antes de DONE.
