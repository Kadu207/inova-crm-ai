# Spec 071 — Matriz de permissões

Companheiro de [`spec.md`](./spec.md). **Rascunho para revisão.** Decisão final
de acesso é **sempre do backend**, por `tenant + usuário + papel + permissão`
(RNF-02/06). O frontend só apresenta/esconde. Rota autenticada nova **nasce
fechada**: sem `@Roles` explícito → 403 para todos (regra fail-closed já vigente,
spec 048, `backend/src/auth/roles.guard.ts`). `SUPER_ADMIN` fura listas de
`@Roles` (plataforma), mas não rota sem `@Roles`.

---

## 1. Papéis (existentes, sem inventar)

`SUPER_ADMIN`, `ADMIN`, `MANAGER`, `SALES`, `SUPPORT`, `VIEWER` — enum `UserRole`
e `backend/src/identity/roles.ts`. Hoje `ROLE_PERMISSIONS` é **matriz de
exibição** (rótulos por papel), **não** checagem granular por usuário (D-03).
Esta spec introduz a checagem granular no backend.

---

## 2. Permissões granulares (enum `FinancePermission`)

Cada função do financeiro é uma permissão. O **papel** define o conjunto
**default**; `finance_user_permissions` **sobrepõe** por colaborador (Carlos
liga/desliga por pessoa). O backend decide: `allowed` explícito do usuário vence
o default do papel; sem registro, vale o default do papel.

| Permissão | Significado |
| --- | --- |
| `FIN_VIEW` | Ver telas/dados financeiros liberados |
| `FIN_POST` | Lançar (criar conta a pagar/receber, lançamento) |
| `FIN_EDIT` | Editar lançamento não baixado/conciliado |
| `FIN_SETTLE` | Baixar (registrar pagamento total/parcial) |
| `FIN_REVERSE` | Estornar baixa / reabrir recebível |
| `FIN_RECONCILE` | Conciliar / importar extrato / desfazer conciliação |
| `FIN_CLOSE_CASH` | Abrir/sangrar/suprir/conferir/fechar caixa e período |
| `FIN_MANAGE_ACCOUNTS` | Criar/editar contas e caixas |
| `FIN_MANAGE_CHART` | Gerenciar plano de contas estrutural / categorias / centros de custo |
| `FIN_VIEW_DRE` | Ver DRE e relatórios de resultado/saldo/extrato |
| `FIN_EXPORT` | Exportar CSV/PDF (auditado como EXPORT) |
| `FIN_MANAGE_DDA` | Importar/registrar/gerir DDA |

---

## 3. Default por papel (proposta — confirmar D-04)

`✓` = permitido por default · `—` = negado por default · `A` = só ADMIN+
(MANAGER negado) · `(C)` = decisão de Carlos

| Permissão | SUPER_ADMIN | ADMIN | MANAGER | SALES | SUPPORT | VIEWER |
| --- | :--: | :--: | :--: | :--: | :--: | :--: |
| FIN_VIEW | ✓ | ✓ | ✓ | parcial¹ | — | —² |
| FIN_POST | ✓ | ✓ | ✓ | — | — | — |
| FIN_EDIT | ✓ | ✓ | ✓ | — | — | — |
| FIN_SETTLE | ✓ | ✓ | ✓ (C) | — | — | — |
| FIN_REVERSE | ✓ | ✓ | — (A) | — | — | — |
| FIN_RECONCILE | ✓ | ✓ | ✓ (C) | — | — | — |
| FIN_CLOSE_CASH | ✓ | ✓ | — (A)³ | — | — | — |
| FIN_MANAGE_ACCOUNTS | ✓ | ✓ | — | — | — | — |
| FIN_MANAGE_CHART | ✓ | ✓ | — (A) | — | — | — |
| FIN_VIEW_DRE | ✓ | ✓ | ✓ | — | — | — |
| FIN_EXPORT | ✓ | ✓ | ✓ | parcial¹ | — | — |
| FIN_MANAGE_DDA | ✓ | ✓ | ✓ (C) | — | — | — |

Notas:
1. **SALES** vê/exporta **só o necessário das próprias propostas/cobranças** —
   sem custo, margem, saldo bancário, DRE, caixa ou extrato completo. Escopo
   fino no backend (filtra por propostas do próprio vendedor), não só uma flag.
2. **VIEWER**: por padrão **sem** financeiro sensível. Só vê o que for
   **expressamente liberado** por `finance_user_permissions` (ex.: FIN_VIEW
   restrito a um relatório), nunca DRE/caixa/extrato por default.
3. **MANAGER não reabre período fechado nem exclui lançamento conciliado sem
   aprovação de ADMIN** (regra do pedido). Por isso `FIN_CLOSE_CASH` e
   `FIN_REVERSE` default negados a MANAGER; exclusão de item conciliado exige
   ADMIN mesmo com FIN_EDIT.

**Divergência a confirmar (D-04):** hoje o código dá baixa/estorno/reabertura
**só a ADMIN** (`finance.controller.ts`: `pay`/`payments`/`reopen` = `@Roles(ADMIN)`).
A proposta acima amplia `FIN_SETTLE`/`FIN_RECONCILE`/`FIN_MANAGE_DDA` para
MANAGER (marcado `(C)`). Se Carlos mantiver ADMIN-only para baixa, basta deixar
esses três como `A`. **Nada muda sem a decisão dele.**

---

## 4. Mapa rota → permissão (financeiro atual + novo)

Rotas atuais (`finance.controller.ts`) hoje usam só `@Roles`. A Fatia 2+
adiciona a checagem granular (`@Roles` **e** permissão). Exemplos:

| Rota | Hoje (`@Roles`) | Permissão (novo) |
| --- | --- | --- |
| `GET /invoices`, `/invoices/:id`, `/receivables/summary` | ADMIN, MANAGER | FIN_VIEW |
| `POST /invoices` | ADMIN, MANAGER | FIN_POST |
| `PATCH /invoices/:id` | ADMIN, MANAGER | FIN_EDIT |
| `POST /invoices/:id/approve` | ADMIN, MANAGER | FIN_POST |
| `POST /invoices/:id/pay`, `/payments` | ADMIN | FIN_SETTLE |
| `POST /invoices/:id/reopen` | ADMIN | FIN_REVERSE |
| `POST /invoices/:id/charge` | ADMIN, MANAGER | FIN_VIEW (cobrança) |
| `POST /finance/accounts*` (novo) | ADMIN | FIN_MANAGE_ACCOUNTS |
| `POST /finance/chart-accounts*` (novo) | ADMIN | FIN_MANAGE_CHART |
| `POST /finance/entries*` (novo) | ADMIN, MANAGER | FIN_POST/FIN_EDIT |
| `POST /finance/entries/:id/settle` (novo) | conforme D-04 | FIN_SETTLE |
| `POST /finance/statements/import` (novo) | conforme D-04 | FIN_RECONCILE |
| `POST /finance/reconciliations*` (novo) | conforme D-04 | FIN_RECONCILE |
| `POST /finance/cash/*`, `/period/close` (novo) | ADMIN | FIN_CLOSE_CASH |
| `POST /finance/dda*` (novo) | conforme D-04 | FIN_MANAGE_DDA |
| `GET /finance/dre`, `/reports/*` (novo) | ADMIN, MANAGER | FIN_VIEW_DRE |
| `GET /finance/**/export` (novo) | conforme papel | FIN_EXPORT (+ auditoria EXPORT) |

Toda rota nova declara `@Roles` explícito; sem ele, 403 (fail-closed).

---

## 5. Testes de acesso negado obrigatórios (direto na API)

TDD: teste falha primeiro, implementa, verde, evidência. Prova na **API**, não
escondendo botão.

1. **SUPPORT** em qualquer rota financeira (invoices, entries, accounts, chart,
   settle, reconcile, cash, dda, dre, export) → **403** (reforça spec 048).
2. **VIEWER** nas rotas financeiras sensíveis (DRE, extrato, caixa, saldo) →
   **403** por default; só o que for liberado por `finance_user_permissions`.
3. **SALES** tentando ver **DRE/extrato/saldo/custo** → **403**; só as próprias
   propostas/cobranças.
4. **MANAGER** tentando **reabrir período fechado** (FIN_CLOSE_CASH) e
   **excluir lançamento conciliado** sem ADMIN → **403**.
5. **MANAGER** tentando **estornar** (FIN_REVERSE) quando default negado → 403.
6. **Usuário de outro tenant** lendo/escrevendo/conciliando/exportando qualquer
   entidade financeira → bloqueado por **RLS** (PostgreSQL real) + guard.
7. **Rota financeira nova sem `@Roles`** → **403 por default** (fail-closed).
8. **Permissão granular:** usuário com papel que daria acesso, mas com
   `finance_user_permissions.allowed=false` para a função → **403**; e o inverso
   (VIEWER liberado só para um relatório) → acessa só aquele.
9. **Idempotência + permissão no replay:** replay de baixa/cobrança reautoriza
   pelo papel/permissão **atuais** no banco (rebaixado/desativado → 403), padrão
   `assertCurrentActorRole` já usado em `finance.service.ts`.

---

## 6. Observações de implementação (para a Fatia 2)

- A matriz exibida em **Permissões** (tela/endpoint `GET /users/permissions`) deve
  passar a refletir as permissões granulares reais vindas do backend (hoje é a
  lista estática `ROLE_PERMISSIONS`). Evolução compatível.
- Guard granular: um `@FinancePermission(FIN_SETTLE)` (decorator + guard) somado
  ao `@Roles`, resolvendo default do papel + override do usuário no backend.
- `SUPER_ADMIN` é plataforma: acesso total ao financeiro do tenant em contexto,
  sempre com RLS por `app.tenant_id` (nunca cross-tenant fora do SaaS — §2 da
  constituição).

---

## 7. Decisões de Carlos (2026-12-30, separação do PR #98) — valem sobre o acima

- **Financeiro só ADMIN/MANAGER.** SUPPORT/SALES/VIEWER são negados direto
  na API mesmo com override gravado; a nota 2 (VIEWER liberado por
  override) e o item 8 da seção 5 **não valem mais**. Gravar override
  liberando esses papéis é recusado no backend (400).
- **Override não fura o teto só-ADMIN.** FIN_REVERSE, FIN_CLOSE_CASH,
  FIN_MANAGE_ACCOUNTS e FIN_MANAGE_CHART nunca vão para MANAGER por
  override; a tentativa é recusada no backend (400) e, se houver linha
  legada, `can()` nega.
- **ADMIN mantém:** override não revoga ADMIN. Revogar FIN_VIEW bloqueia
  leitura/cobrança do MANAGER inclusive nas rotas existentes de
  invoices/recebimentos (guard granular aplicado nelas).
- **Guard granular fail-closed:** rota de controller financeiro sem
  `@RequireFinancePermission` nasce fechada (403).
- Dinheiro entra como **string decimal de 2 casas** (nunca number/float);
  FKs compostas `(tenant_id, id)` + CHECKs na migration; editar valor de
  parcelado reconcilia as parcelas abertas; PARTIAL não edita/cancela
  (409); filtro OVERDUE é derivado por vencimento.
