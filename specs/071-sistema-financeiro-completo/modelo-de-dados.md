# Spec 071 — Modelo de dados

Companheiro de [`spec.md`](./spec.md). **Rascunho para revisão — nenhuma
migration/alteração de schema foi feita.** Regras que valem para **toda tabela
nova** deste modelo (constituição §2 + RNF-01/04):

- `tenant_id TEXT NOT NULL` + FK `tenants(id) ON DELETE CASCADE`.
- **RLS na mesma migration de nascimento:** `ENABLE` + `FORCE ROW LEVEL
SECURITY`, policy `tenant_isolation` por `app.tenant_id`, grants mínimos a
  `crm_app` (`SELECT, INSERT, UPDATE, DELETE` — sem `CREATE`/`TRUNCATE`),
  seguindo exatamente `20261227010000_idempotency_records/migration.sql`.
  Migration roda como dono (`inova`); API roda como `crm_app`
  (NOSUPERUSER/NOBYPASSRLS). Em prod o padrão do projeto é aplicar o SQL como
  superuser + `prisma migrate resolve --applied` (baseline §Sequência oficial,
  nota migrate) — a migration deve ser **aditiva e idempotente**
  (`IF NOT EXISTS`, `DROP POLICY IF EXISTS`).
- **Dinheiro:** `Decimal(15,2)` (Decisão D-02, igual a `invoices`/`payments`).
  Nunca float. Arredondamento financeiro no backend.
- **Datas:** `competence_date`, `due_date`, `settled_at`/`paid_at` **separadas**;
  armazenar em UTC, regra de negócio em `America/Sao_Paulo`.
- Índices por `tenant_id` + colunas de filtro (datas, status, categoria, conta).
- `created_at`/`updated_at` em toda tabela; auditoria por escrita (RNF-05).
- Toda categoria/conta/plano **usado** não se exclui — só inativa (`active`).

> Nomes de modelo/coluna abaixo são **propostos**; os finais entram na migration
> da fatia, validados por `npm run gate` (Prisma validate). Enums em
> `MAIÚSCULA` seguindo o schema atual.

---

## 1. Existente — reaproveitar (sem quebrar)

Provado em `backend/prisma/schema.prisma`:

| Modelo                         | Tabela                    | Papel no financeiro               | Observação                                                                                                                                                                                                            |
| ------------------------------ | ------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Proposal` (~905)              | `proposals`               | Origem comercial do recebível     | `ProposalStatus` inclui `ACCEPTED` → gatilho de conta a receber (RF-03)                                                                                                                                               |
| `ServiceOrder` (~1007)         | `service_orders`          | Origem do recebível               | `ServiceOrderStatus.COMPLETED` → gatilho                                                                                                                                                                              |
| `Contract` (~1156)             | `contracts`               | Vínculo opcional da fatura        | `value Decimal(15,2)`                                                                                                                                                                                                 |
| `Invoice` (~1178)              | `invoices`                | **Recebível** (fatura de serviço) | `InvoiceStatus` DRAFT/PENDING_APPROVAL/APPROVED/SENT/PAID/OVERDUE/CANCELLED; `amount Decimal(15,2)`; `clientName/location/description`; `@@unique([tenantId, number])`; **valor único, sem parcelas/categoria/conta** |
| `Payment` (~1205)              | `payments`                | Baixa do recebível                | `PaymentStatus` PENDING/COMPLETED/FAILED/REFUNDED; `PaymentMethod` CASH/PIX/BOLETO/CREDIT_CARD/BANK_TRANSFER/OTHER; `destinationAccount`; `method`; `reference`; `paidAt`                                             |
| `AuditLog` (~884)              | `audit_logs`              | Auditoria financeira              | `AuditAction` CREATE/UPDATE/DELETE/LOGIN/EXPORT/WEBHOOK; `metadata Json` (antes/depois vão aqui — D-05)                                                                                                               |
| `OutboxEvent` (~1228)          | `outbox_events`           | Eventos `finance.*`               | `event_id` determinístico (spec 061)                                                                                                                                                                                  |
| `IdempotencyRecord` (~1629)    | `idempotency_records`     | Idempotência de rota              | reusar via `IdempotencyService`                                                                                                                                                                                       |
| `NotificationDelivery` (~1718) | `notification_deliveries` | Ledger de alerta/cobrança         | reusar                                                                                                                                                                                                                |

**Evolução aditiva permitida** (nunca drop em uso): `invoices` pode ganhar
`entry_id` (FK ao lançamento) e `installment_id`; `payments` pode ganhar
`account_id`, `fee_amount`, `net_amount`, `expected_settlement_date` (maquininha,
Fatia 3). Backfill idempotente + rollback descritos na fatia.

---

## 2. Decisão A — backbone de lançamentos (D-01)

**Recomendado:** `finance_entries` é o backbone de **contas a pagar e receber**.
A fatura (`invoices`) permanece o recebível de **origem comercial** (proposta/OS)
e passa a **apontar** para um `finance_entries` (RECEIVABLE) via `entry_id`, 1:1,
com `origin_key` idempotente — **sem duplicar lançamento**. Contas a pagar e
lançamentos avulsos existem só em `finance_entries` (não viram `invoices`).

```
proposta ACCEPTED / OS COMPLETED ──(origin_key único)──► finance_entries (RECEIVABLE)
                                                                 ▲
                                                 invoices.entry_id (1:1, recebível comercial)
                                                                 │
                                       finance_installments ◄────┘ (parcelas, opcional)
                                                 │
                                       finance_settlements (baixas) ──► finance_accounts (conta/caixa)
```

A geração proposta/OS → lançamento usa o núcleo de idempotência
(`operation_id` estável + `origin_key` no fingerprint): reenviar/repetir não
cria segundo lançamento (RF-03). Padrão já existe para `convert-to-service-order`
(`@@unique(proposalId)` devolvendo a OS existente — spec 061 achado 3).

---

## 3. Tabelas novas (propostas)

### 3.1 `finance_accounts` — contas e caixas (Fatia 2/5)

| Coluna                | Tipo                      | Nota                                                   |
| --------------------- | ------------------------- | ------------------------------------------------------ |
| id                    | TEXT PK                   | cuid                                                   |
| tenant_id             | TEXT                      | RLS                                                    |
| name                  | TEXT                      | ex.: "Itaú CC", "Caixa Loja"                           |
| kind                  | ENUM `FinanceAccountKind` | CHECKING/SAVINGS/INVESTMENT/DIGITAL_WALLET/CASH_DRAWER |
| bank                  | TEXT?                     |                                                        |
| agency_masked         | TEXT?                     | mascarado ao exibir                                    |
| account_masked        | TEXT?                     | mascarado ao exibir                                    |
| opening_balance       | Decimal(15,2)             | saldo inicial                                          |
| opening_balance_date  | Date                      |                                                        |
| currency              | TEXT default `BRL`        |                                                        |
| responsible_user_id   | TEXT?                     | caixa por responsável                                  |
| location              | TEXT?                     | caixa por local                                        |
| active                | Boolean default true      | inativa, não exclui                                    |
| created_at/updated_at | timestamp                 |                                                        |

Índices: `(tenant_id)`, `(tenant_id, active)`. Saldo realizado/previsto/
disponível é **calculado** a partir de baixas/lançamentos conciliados vs.
previstos (não coluna materializada no MVP).

### 3.2 `finance_chart_accounts` — plano de contas hierárquico (Fatia 2)

| Coluna                | Tipo                    | Nota                                                         |
| --------------------- | ----------------------- | ------------------------------------------------------------ |
| id                    | TEXT PK                 |                                                              |
| tenant_id             | TEXT                    | RLS                                                          |
| parent_id             | TEXT?                   | FK self (hierarquia)                                         |
| code                  | TEXT                    | ex.: "3.1.01"                                                |
| name                  | TEXT                    |                                                              |
| type                  | ENUM `ChartAccountType` | REVENUE/COST/EXPENSE/TAX/INVESTMENT/TRANSFER/ASSET/LIABILITY |
| is_system             | Boolean default false   | nós base do seed                                             |
| active                | Boolean default true    | usado → só inativa                                           |
| created_at/updated_at |                         |                                                              |

Índices/constraints: `@@unique(tenant_id, code)`, `(tenant_id, parent_id)`,
`(tenant_id, type)`. **Não excluir** categoria com lançamento — bloqueio no
backend (checar referência) → só `active=false`.

### 3.3 `finance_cost_centers` — centros de custo (Fatia 2, opcional por tenant)

`id, tenant_id, code, name, active, timestamps`. `@@unique(tenant_id, code)`.

### 3.4 `finance_entries` — lançamentos a pagar/receber (Fatia 2) — backbone

| Coluna                | Tipo                      | Nota                                                               |
| --------------------- | ------------------------- | ------------------------------------------------------------------ |
| id                    | TEXT PK                   |                                                                    |
| tenant_id             | TEXT                      | RLS                                                                |
| direction             | ENUM `FinanceDirection`   | RECEIVABLE / PAYABLE                                               |
| description           | TEXT                      |                                                                    |
| chart_account_id      | TEXT                      | FK plano de contas                                                 |
| cost_center_id        | TEXT?                     | FK                                                                 |
| company_id            | TEXT?                     | cliente/fornecedor (reusa `companies`)                             |
| contact_id            | TEXT?                     | reusa `contacts`                                                   |
| account_id            | TEXT?                     | conta/caixa prevista (FK `finance_accounts`)                       |
| amount                | Decimal(15,2)             | valor total                                                        |
| discount              | Decimal(15,2) default 0   |                                                                    |
| interest_fine         | Decimal(15,2) default 0   | juros/multa quando aplicável                                       |
| competence_date       | Date                      | competência (DRE competência)                                      |
| due_date              | Date                      | vencimento                                                         |
| status                | ENUM `FinanceEntryStatus` | OPEN/PARTIAL/SETTLED/OVERDUE/CANCELLED (derivado como em `enrich`) |
| recurrence            | ENUM `FinanceRecurrence`  | NONE/INSTALLMENTS/RECURRING                                        |
| recurrence_meta       | Json?                     | nº parcelas, periodicidade                                         |
| origin_type           | TEXT?                     | PROPOSAL/SERVICE_ORDER/INVOICE/DDA/MANUAL                          |
| origin_id             | TEXT?                     | id da origem                                                       |
| origin_key            | TEXT?                     | chave idempotente de origem                                        |
| created_by            | TEXT?                     | ator                                                               |
| created_at/updated_at |                           |                                                                    |

Índices: `(tenant_id)`, `(tenant_id, direction, status)`,
`(tenant_id, due_date)`, `(tenant_id, competence_date)`,
`(tenant_id, chart_account_id)`, `@@unique(tenant_id, origin_type, origin_id)`
(onde houver origem) **e** `@@unique(tenant_id, origin_key)` para a geração única
proposta/OS. Estado derivado por regra única no backend (reusar o padrão
`enrich` de `finance.service.ts`: SETTLED quando saldo 0, OVERDUE por `due_date`,
PARTIAL, OPEN; CANCELLED/rascunho conforme status gravado).

> **Fatia 2 (implementado):** a tabela nasce com `origin_type/origin_id/origin_key`,
> mas só o `@@unique(tenant_id, origin_key)` foi criado; os `origin_*` ficam nulos
> até a Fatia 3 ligar proposta/OS/invoice. O `@@unique(tenant_id, origin_type,
origin_id)` entra na Fatia 3, junto com a atribuição de receita/custo à OS — que
> é a base do **ROI por OS** do RF-07 (decidido por Carlos: cliente e geral).

### 3.5 `finance_installments` — parcelas (Fatia 2/3)

`id, tenant_id, entry_id (FK), number, amount Decimal(15,2), due_date,
status (OPEN/PARTIAL/SETTLED/OVERDUE/CANCELLED), timestamps`.
`@@unique(tenant_id, entry_id, number)`, `(tenant_id, due_date)`.

### 3.6 `finance_settlements` — baixas (Fatia 3)

Baixa total/parcial de lançamento/parcela, com forma e conta.

| Coluna                   | Tipo                          | Nota                                           |
| ------------------------ | ----------------------------- | ---------------------------------------------- |
| id                       | TEXT PK                       |                                                |
| tenant_id                | TEXT                          | RLS                                            |
| entry_id                 | TEXT                          | FK (ou installment_id)                         |
| installment_id           | TEXT?                         | FK                                             |
| account_id               | TEXT                          | conta/caixa onde entrou/saiu                   |
| amount                   | Decimal(15,2)                 | valor baixado                                  |
| method                   | ENUM `PaymentMethod` (reusar) |                                                |
| destination_account      | TEXT?                         | obrigatório p/ PIX/transferência (regra atual) |
| fee_amount               | Decimal(15,2) default 0       | taxa maquininha (crédito/débito)               |
| net_amount               | Decimal(15,2)                 | líquido = amount − fee                         |
| expected_settlement_date | Date?                         | data prevista de recebimento (cartão)          |
| reference                | TEXT?                         |                                                |
| reversed                 | Boolean default false         | estorno audita, não apaga                      |
| settled_at               | timestamp                     |                                                |
| created_by               | TEXT?                         |                                                |
| created_at/updated_at    |                               |                                                |

> **Decisão B (D-04/D-05):** unificar baixa num `finance_settlements` genérico
> **ou** reusar `payments` para recebíveis e criar settlement só para a pagar?
> Recomendado: `finance_settlements` genérico para o backbone; manter
> `payments` como está para o recebível comercial (fatura) e **ligar** (um
> settlement referencia o payment quando a origem é fatura), para não duplicar
> baixa. Confirmar com Carlos.

### 3.7 `finance_card_fee_rules` — taxas de maquininha (Fatia 3)

`id, tenant_id, brand (ENUM/TEXT), method (CREDIT_CARD/DEBIT_CARD), installments
(Int), fee_percent Decimal(5,2), settlement_days (Int), active, timestamps`.
Simulação (taxa por parcela, líquido, data prevista) **calculada no backend**.
Taxas reais vêm de Carlos (decisão 7).

> Nota: `PaymentMethod` atual não tem `DEBIT_CARD` separado (só `CREDIT_CARD`);
> avaliar enum aditivo na Fatia 3 se Carlos quiser débito distinto.

### 3.8 `finance_statement_imports` — importação de extrato (Fatia 4)

`id, tenant_id, account_id (FK), source (ENUM OFX/CSV/CNAB), file_hash, status
(PENDING/PREVIEW/APPLIED/REJECTED), line_count, accepted_count, rejected_count,
imported_by, created_at`. **Idempotência:** `@@unique(tenant_id, account_id,
file_hash)` + núcleo `idempotency_records` (reimportar o mesmo arquivo não
duplica).

### 3.9 `finance_statement_lines` — linhas de extrato (Fatia 4)

`id, tenant_id, import_id (FK), account_id, external_id (fitid/id do banco)?,
posted_at, amount Decimal(15,2), description, line_hash, recon_state
(UNRECONCILED/SUGGESTED/RECONCILED/DIVERGENT/IGNORED), ignored_reason?,
created_at`. Dedupe: `@@unique(tenant_id, account_id, external_id)` quando houver
id; senão `@@unique(tenant_id, account_id, line_hash)`.
`(tenant_id, recon_state)`, `(tenant_id, posted_at)`.

### 3.10 `finance_reconciliations` — conciliações (Fatia 4)

`id, tenant_id, statement_line_id (FK), entry_id?/settlement_id?, state
(SUGGESTED/CONFIRMED/UNDONE), is_internal_transfer Boolean default false
(transferência entre contas próprias — não entra no DRE), matched_by, matched_at,
undone_by?, undone_at?, note?`. Sugestão **não baixa**; desfazer audita e não
apaga a linha de extrato. `(tenant_id, state)`.

### 3.11 `finance_categorization_rules` — regras de sugestão (Fatia 4)

`id, tenant_id, match_pattern, chart_account_id, cost_center_id?, priority Int,
active, timestamps`. Só **sugere**; backend/usuário confirma. IA nunca decide
final.

### 3.12 `finance_dda` — DDA (Fatia 6)

`id, tenant_id, payer, beneficiary, bank, barcode_masked, document, amount
Decimal(15,2), due_date, status (PRESENTED/PENDING_REVIEW/SCHEDULED/PAID/IGNORED),
external_id?, doc_hash, generated_entry_id? (FK finance_entries PAYABLE),
imported_by, created_at`. Dedupe: `@@unique(tenant_id, external_id)` / `(tenant_id,
doc_hash)`. Gera **conta a pagar pendente de conferência**, nunca paga sozinho.

### 3.13 `finance_cash_movements` — caixa físico (Fatia 5)

`id, tenant_id, account_id (CASH_DRAWER), kind (OPEN/WITHDRAWAL/SUPPLY/COUNT/
CLOSE), amount Decimal(15,2), justification?, created_by, created_at`.
`(tenant_id, account_id, created_at)`.

### 3.14 `finance_period_closings` — fechamentos (Fatia 5)

`id, tenant_id, account_id? (null = período geral), period_start, period_end,
opening_amount Decimal(15,2), expected_amount Decimal(15,2), counted_amount
Decimal(15,2)?, difference Decimal(15,2)?, justification?, closed_by, closed_at`.
Fechamento **impede edição retroativa** no backend (lançamento/baixa com data
dentro de período fechado → 403/erro determinístico; correção só por
ajuste/estorno auditado). `@@unique(tenant_id, account_id, period_start,
period_end)`.

### 3.15 `finance_user_permissions` — permissões granulares (Fatia 2)

`id, tenant_id, user_id (FK users), permission (ENUM `FinancePermission`),
allowed Boolean, updated_by, created_at/updated_at`.
`@@unique(tenant_id, user_id, permission)`. Enum de permissões em
[`matriz-permissoes.md`](./matriz-permissoes.md). Decisão final no backend:
papel define o **default**; esta tabela **sobrepõe** por colaborador.

---

## 4. Enums novos (propostos)

- `FinanceAccountKind`: CHECKING, SAVINGS, INVESTMENT, DIGITAL_WALLET, CASH_DRAWER
- `ChartAccountType`: REVENUE, COST, EXPENSE, TAX, INVESTMENT, TRANSFER, ASSET, LIABILITY
- `FinanceDirection`: RECEIVABLE, PAYABLE
- `FinanceEntryStatus`: OPEN, PARTIAL, SETTLED, OVERDUE, CANCELLED
- `FinanceRecurrence`: NONE, INSTALLMENTS, RECURRING
- `StatementSource`: OFX, CSV, CNAB
- `ReconState` (linha): UNRECONCILED, SUGGESTED, RECONCILED, DIVERGENT, IGNORED
- `ReconciliationState`: SUGGESTED, CONFIRMED, UNDONE
- `DdaStatus`: PRESENTED, PENDING_REVIEW, SCHEDULED, PAID, IGNORED
- `CashMovementKind`: OPEN, WITHDRAWAL, SUPPLY, COUNT, CLOSE
- `FinancePermission`: ver matriz
- Reusar `PaymentMethod`/`PaymentStatus` (avaliar aditivo `DEBIT_CARD`).

---

## 5. RLS — modelo da migration (a repetir em cada tabela nova)

Idêntico a `20261227010000_idempotency_records/migration.sql` (comprovado):

```sql
-- (após CREATE TABLE ... e índices e FK de tenant)
DO $$
BEGIN
  EXECUTE 'ALTER TABLE "finance_entries" ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE "finance_entries" FORCE ROW LEVEL SECURITY';
  EXECUTE 'DROP POLICY IF EXISTS tenant_isolation ON "finance_entries"';
  EXECUTE 'CREATE POLICY tenant_isolation ON "finance_entries"
    AS PERMISSIVE FOR ALL
    USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))
    WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))';
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "finance_entries" TO crm_app';
  END IF;
END $$;
```

Prova obrigatória por tabela (EDD, Fatia correspondente): tenant A não lê/escreve/
concilia/exporta dado de tenant B; sem `app.tenant_id` nada é lido/escrito
(fail-closed); insert sem tenant recusado — em **PostgreSQL real** como `crm_app`
(padrão dos testes gated de idempotência, `RUN_IDEMPOTENCY_INTEGRATION=1`).

---

## 6. Idempotência — reuso (D-06)

- CRUD de criação → `IdempotencyService.executeCreate` (classe C), igual a
  `finance.service.ts:createIdempotent`.
- Baixa/estorno/conciliação/fechamento → `IdempotencyService.execute` com lock
  da linha (padrão `lockInvoice`/`registerPaymentIdempotent`).
- Importação de extrato/DDA → `operation_id` estável + `file_hash`/`external_id`
  no fingerprint; dedupe também por `@@unique` natural (linha/boleto).
- Efeitos externos (alerta/cobrança) → outbox `event_id` determinístico +
  ledger `notification_deliveries` (já existe).

---

## 7. Auditoria (D-05)

- Genérica: `OperationAuditInterceptor` já cobre toda escrita autenticada
  (ator/entidade/origem/resultado/IP), sem corpo/secret.
- Domínio (novo): baixa, estorno, conciliação, fechamento e exclusão de
  lançamento conciliado gravam `AuditLog` explícito com
  `metadata.action` = SETTLE/REVERSE/RECONCILE/CLOSE/DELETE e
  `metadata.before`/`metadata.after` (valor, estado, saldo), passando por
  `sanitizeAuditMetadata` (remove token/secret/foto/base64). Sem número de conta
  bancária completo em metadata (só mascarado).
