# Spec 071 — Fatia 3 (Tasks): Baixas + formas de pagamento (maquininha)

**Base:** `origin/main` (`97d4ce8`, com a Fatia 2 já em produção via PR #99).
**Branch:** `feat/071-financeiro-fatia3-baixas-maquininha`.
**Princípio:** fatia pequena e revisável, **aditiva**, TDD + EDD, RLS na migration de
nascimento, idempotência reusando o núcleo, auditoria antes/depois, dinheiro
`Decimal(15,2)` como string de 2 casas. **PR draft, sem merge/deploy até Carlos.**

> Decisões já aprovadas (spec §8): backbone de lançamentos (`finance_entries`),
> `Decimal(15,2)`, MANAGER baixa/concilia mas **estorno é só ADMIN** (D-04),
> auditoria antes/depois via `metadata.action` (D-05). Defaults da maquininha:
> motor com tabela `finance_card_fee_rules` configurável; `DEBIT_CARD` já existe
> no enum `PaymentMethod` (nada a migrar); `finance_settlements` genérico.

---

## 0. Sub-split recomendado (para o PR ser pequeno e seguro)

A Fatia 3 da spec reúne três coisas; a terceira toca o fluxo de faturas **em
produção**. Para revisão segura, divido em dois PRs:

- **Fatia 3a (este PR) — baixas + maquininha no backbone novo.** Só tabelas
  novas (`finance_settlements`, `finance_card_fee_rules`). **Zero alteração em
  `invoices`/`payments`.** Baixa total/parcial de `finance_entries`/parcelas,
  estorno (ADMIN), taxas de maquininha configuráveis + simulação no backend.
- **Fatia 3b (PR seguinte) — integração comercial.** Geração idempotente
  proposta/OS/fatura → `finance_entries` RECEIVABLE (`origin_key`), `invoices.entry_id`
  (1:1), unique `(tenant_id, origin_type, origin_id)`, espelho de baixa
  fatura↔lançamento (sem duplicar) e colunas aditivas em `payments`
  (`account_id`, `fee_amount`, `net_amount`, `expected_settlement_date`). É a
  base do **ROI por OS** (RF-07/D-08).

Este documento detalha a **3a**. A 3b entra em `tasks-fatia-3b.md` após revisão.

---

## 1. Escopo da 3a

- **Baixar** lançamento (`finance_entries`) ou parcela (`finance_installments`),
  total ou parcial, com forma de pagamento e conta/caixa. Estado derivado
  OPEN→PARTIAL→SETTLED (nunca grava OVERDUE; mesmo padrão do `enrich`).
- **Formas de pagamento:** `PaymentMethod` (CASH/PIX/BOLETO/CREDIT_CARD/
  DEBIT_CARD/BANK_TRANSFER/OTHER). `destinationAccount` obrigatório p/
  PIX/BANK_TRANSFER (regra já vigente em `payments`).
- **Maquininha:** `finance_card_fee_rules` (por bandeira × método × nº de
  parcelas → `fee_percent`, `settlement_days`). Simulação **no backend**: taxa,
  líquido e data prevista de recebimento. Taxas reais as cadastra Carlos; começo
  com exemplos de seed não-destrutivos (só dev/test).
- **Estorno** de baixa (FIN_REVERSE, **só ADMIN**): marca `reversed`, reabre o
  estado do lançamento/parcela, **não apaga** a linha (auditado).
- Fora da 3a: qualquer toque em `invoices`/`payments`, proposta/OS, DRE/ROI.

---

## 2. Schema (aditivo — só tabelas novas)

### 2.1 `FinanceSettlement` / `finance_settlements`

`id, tenant_id, entry_id, installment_id?, account_id, amount Decimal(15,2),
method PaymentMethod, destination_account?, fee_amount Decimal(15,2) default 0,
net_amount Decimal(15,2), card_fee_rule_id?, card_brand?, card_installments? Int,
expected_settlement_date?, reference?, reversed Boolean default false,
reversed_at?, reversed_by_id?, settled_at, created_by_id?, created_at, updated_at`.

- FKs compostas `(tenant_id, ref)`→`(tenant_id, id)`: `tenant`, `entry`
  (ON DELETE CASCADE), `installment?` (CASCADE), `account` (RESTRICT — baixa
  referencia conta viva), `cardFeeRule?` (SET NULL), `created_by`/`reversed_by`
  (SET NULL). Exige `(tenant_id, id)` unique em `finance_card_fee_rules` (novo).
- Índices: `(tenant_id)`, `(tenant_id, entry_id)`, `(tenant_id, account_id)`,
  `(tenant_id, settled_at)`, `(tenant_id, reversed)`.
- CHECKs: `amount > 0`, `fee_amount >= 0`, `net_amount >= 0`,
  `net_amount = amount - fee_amount` (validado tb. no backend);
  `card_installments >= 1` quando não nulo.

### 2.2 `FinanceCardFeeRule` / `finance_card_fee_rules`

`id, tenant_id, brand TEXT, method PaymentMethod, installments Int,
fee_percent Decimal(5,2), settlement_days Int, active Boolean default true,
created_by_id?, created_at, updated_at`.

- Unique: `(tenant_id, brand, method, installments)`, `(tenant_id, id)`.
- Índices: `(tenant_id)`, `(tenant_id, active)`.
- CHECKs: `installments >= 1`, `fee_percent >= 0 AND fee_percent <= 100`,
  `settlement_days >= 0`, `method IN ('CREDIT_CARD','DEBIT_CARD')`,
  `length(btrim(brand)) > 0`.

### 2.3 Relações aditivas (lado novo apenas)

`FinanceEntry.settlements`, `FinanceInstallment.settlements`,
`FinanceAccount.settlements`. Nenhuma coluna nova em tabela existente na 3a.

### 2.4 Migration

Arquivo `backend/prisma/migrations/<ts>_finance_fatia3_settlements/migration.sql`,
**idempotente** (`IF NOT EXISTS`, `DO $$ ... pg_constraint`), FKs compostas,
CHECKs e **RLS ENABLE+FORCE + policy `tenant_isolation` + grant `crm_app`** no
mesmo arquivo, idêntico ao padrão de `20261228140000_finance_fatia2`.

---

## 3. Backend (módulo `finance-management/`)

- `dto/finance-settlement.dto.ts`: `SettleEntryDto` (installmentId?, amount
  `@IsMoneyString`, method `@IsEnum`, accountId, destinationAccount?,
  card {brand, installments}?, reference?, settledAt?), `ReverseSettlementDto`
  (reason?), `ListSettlementsQueryDto`.
- `dto/finance-card-fee-rule.dto.ts`: CRUD + `SimulateCardFeeDto`
  (brand, method, installments, amount).
- `finance-settlements.service.ts`:
  - `settle(tenantId, entryId, dto, attempt, actorId)` — `idempotency.execute`
    com lock do lançamento (`SELECT … FOR UPDATE`), soma baixas ativas, valida
    que não excede o saldo, cria `finance_settlements`, deriva status do
    lançamento/parcela, `writeFinanceAudit` (metadata.action=`SETTLE`,
    antes/depois = estado+saldo). `replayRoles=[ADMIN, MANAGER]`.
  - `reverse(tenantId, settlementId, dto, attempt, actorId)` — lock, marca
    `reversed`, reabre estado, audita (`REVERSE`). `replayRoles=[ADMIN]`.
  - `listByEntry(tenantId, entryId)`.
  - regra: lançamento/ parcela de origem INVOICE → **409** na 3a (baixa pela
    fatura; espelho vem na 3b); evita baixa dupla.
- `finance-card-fee-rules.service.ts`: CRUD (inativa, não exclui) + `simulate()`
  (puro: `fee = round(amount * fee_percent/100, 2)`, `net = amount - fee`,
  `expectedSettlementDate = settledAt + settlement_days` em `America/Sao_Paulo`).
- `finance-settlements.controller.ts` + `finance-card-fee-rules.controller.ts`:
  `@UseGuards(FinancePermissionGuard)`, `@Roles`, `@RequireFinancePermission`,
  `@IdempotencyKey`/`unwrapIdempotent` nas mutações.
- Estender `writeFinanceAudit` para aceitar `metaAction`/`extra` opcional
  (compatível). Novo helper `settlementSnapshot`.
- Registrar providers/controllers no `FinanceManagementModule`.

### 3.1 Rotas → permissão

| Rota                                    | `@Roles`       | Permissão             |
| --------------------------------------- | -------------- | --------------------- |
| `POST /finance/entries/:id/settle`      | ADMIN, MANAGER | `FIN_SETTLE`          |
| `GET  /finance/entries/:id/settlements` | ADMIN, MANAGER | `FIN_VIEW`            |
| `POST /finance/settlements/:id/reverse` | ADMIN          | `FIN_REVERSE`         |
| `GET  /finance/card-fee-rules`          | ADMIN, MANAGER | `FIN_VIEW`            |
| `POST /finance/card-fee-rules/simulate` | ADMIN, MANAGER | `FIN_VIEW`            |
| `POST/PATCH /finance/card-fee-rules*`   | ADMIN          | `FIN_MANAGE_ACCOUNTS` |

Toda rota nova declara `@Roles` + `@RequireFinancePermission` (fail-closed).

---

## 4. Testes (TDD — vermelho → verde → evidência)

Unit (sem banco): simulação de maquininha (centavos, 1x débito, n× crédito,
arredondamento); derivação OPEN→PARTIAL→SETTLED; baixa parcial somando; baixa
acima do saldo → 400; destinationAccount exigido p/ PIX/transferência; estorno
reabre estado; origem INVOICE → 409. RLS real (gated `RUN_RLS_INTEGRATION=1`,
PostgreSQL): tenant A não baixa/estorna/lê settlement do tenant B; sem
`app.tenant_id` nada lê/escreve. Idempotência: replay de `settle` não duplica
baixa; ator rebaixado no replay → 403. Acesso negado na API: SUPPORT/SALES/VIEWER
→ 403 em settle/reverse/rules; MANAGER em `reverse` → 403 (só ADMIN); rota sem
`@RequireFinancePermission` → 403.

---

## 5. Critérios de aceite da 3a

- [ ] Migration aditiva/idempotente com RLS provada em PostgreSQL real.
- [ ] Baixa total/parcial de lançamento e de parcela, estado derivado correto.
- [ ] Maquininha: regra configurável + simulação no backend (taxa/líquido/data).
- [ ] Estorno só ADMIN, auditado, sem apagar a baixa.
- [ ] Idempotência no replay de baixa (sem duplicar) + reautorização atual.
- [ ] Acesso negado provado **direto na API** (papel + permissão granular).
- [ ] `npm run gate` (foundation) PASS; typecheck/unit verdes.
- [ ] PR **draft**, sem merge/deploy; revisão de Carlos/Ipê.

---

## 6. Guardrails

Sem `.env`/secret; agência/conta só mascaradas; sem número de cartão/chave em
auditoria ou log; nada de integração bancária real; dinheiro nunca float; sem
tocar `invoices`/`payments`/proposta/OS na 3a; sem merge/deploy sem Carlos.
