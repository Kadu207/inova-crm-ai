# Spec 071 — Sistema Financeiro Completo

**ID:** `071-sistema-financeiro-completo`
**Status:** rascunho (Fatia 1 — aguardando revisão de Carlos e do Ipê)
**Autor:** Agente Build (sessão Claude Code) a partir da especificação colada por Carlos
**Data:** 2026-12-28
**Fonte autoritativa do pedido:** `C:\Projetos DEV\Inova CRM AI - MUSE\claude-prompt-sistema-financeiro-completo.md`

> **Esta entrega (Fatia 1) é só documento.** Nenhum código, schema Prisma ou
> migration foi alterado. O objetivo é fechar escopo, modelo de dados e matriz
> de permissões, mapear o que já existe vs. o que será criado, e expor as
> divergências e decisões antes de implementar. Ver [`modelo-de-dados.md`](./modelo-de-dados.md)
> e [`matriz-permissoes.md`](./matriz-permissoes.md).

---

## 1. Contexto e problema

O CRM já tem um módulo **financeiro parcial e em produção**, limitado a
**recebimentos** (faturas de serviço + pagamentos), provado por código:

- `backend/prisma/schema.prisma`: `model Invoice` (linha ~1178), `model Payment`
  (~1205), `model Contract` (~1156), `model Proposal` (~905),
  `model ServiceOrder` (~1007). Dinheiro em `Decimal(15,2)`.
- `backend/src/finance/finance.service.ts`: estados derivados
  QUITADO/PARCIAL/ABERTO/VENCIDO/RASCUNHO/CANCELADO (`enrich`, ~780); baixa
  total/parcial com forma e conta/chave destino (`registerPaymentInTx`, ~591);
  quitar (`markPaid`), reabrir/estornar (`reopen`), cobrança humana
  (`generateCharge`), resumo (`receivablesSummary`), alertas de vencimento
  (`runReceivableAlerts` + cron `dailyReceivableAlerts`).
- `backend/src/finance/finance.controller.ts`: rotas `/invoices*` com `@Roles`
  (lista/resumo/get/approve/charge = ADMIN+MANAGER; pay/payments/reopen = ADMIN).
- Frontend: `frontend/app/(crm)/financeiro/page.tsx` e entradas `/financeiro` +
  `/cobranca` no menu (`frontend/lib/navigation.ts`), restritas a
  `ADMIN_MANAGER_ROLES`.
- Specs anteriores: `005-financeiro` (ciclo proposta→contrato→fatura→pagamento),
  `054-recebimentos-cobranca` (recebíveis + cobrança + alertas).

**Problema:** não existe o financeiro de gestão que a Inova TI precisa para o
dia a dia. Não há **contas bancárias/caixa**, **plano de contas**,
**categorização**, **contas a pagar**, **lançamentos genéricos/parcelados/
recorrentes**, **conciliação bancária (extrato)**, **DDA**, **DRE** nem
**relatórios/gráficos/exportação**. Recebimentos são faturas de valor único
(sem parcelas), não ligadas a plano de contas nem a conta bancária, e o
“recebido” é derivado de pagamentos, não de saldo de conta.

**Impacto se não resolver:** Carlos continua controlando caixa, contas a pagar,
conciliação e resultado fora do CRM (planilha/banco), sem visão de fluxo,
inadimplência ou DRE, e sem trilha de auditoria financeira única por tenant.

---

## 2. Objetivo

Entregar o financeiro de gestão completo do CRM — contas/caixa, plano de contas,
lançamentos a pagar/receber, baixas e formas de pagamento, conciliação bancária,
DDA (import/manual), relatórios/gráficos/DRE gerencial e telas —
**reaproveitando e evoluindo** o módulo de recebimentos existente, com backend
como única fonte de regra, RLS desde o nascimento de cada tabela, idempotência
reusando o núcleo atual, auditoria em toda escrita financeira, dinheiro sem
float e permissões por papel + granulares, **em fatias pequenas e revisáveis**.

### Fora de escopo (desta spec / do produto nesta fase)

- **Integração bancária real** (Open Finance, API de banco, boleto registrado,
  PIX com QR/gateway, DDA automático via banco). Só em fase separada, com
  banco/provedor escolhido por Carlos e credenciais fora do chat. Não inventar
  API, endpoint, certificado nem credencial.
- **Regra fiscal/contábil / NF-e / SPED / apuração de imposto.** O DRE aqui é
  **gerencial** até Carlos validar com contador.
- **Envio automático de cobrança ao cliente.** Continua humano e aprovado
  (como hoje).
- **`app.inovatitech.com.br`** (outro projeto) — intocado. O app do técnico
  deste CRM é `slatec.inovatitech.com.br`.
- **Fatia 1 não implementa nada.** É spec + modelo + matriz.

---

## 3. Usuários e papéis

Papéis existentes no código (`backend/src/generated/prisma` enum `UserRole`;
`backend/src/identity/roles.ts`): `SUPER_ADMIN`, `ADMIN`, `MANAGER`, `SALES`,
`SUPPORT`, `VIEWER` — **batem** com o pedido de Carlos, sem papel novo.

| Ator          | Papel                   | Interesse no financeiro                                                                                                                                                                               |
| ------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Carlos / dono | `ADMIN` / `SUPER_ADMIN` | Tudo: contas, plano de contas, lançamentos, baixas, conciliação, caixa, DDA, DRE, fechamento, config e permissões por colaborador                                                                     |
| Gestor        | `MANAGER`               | Lê relatórios/DRE, lança/categoriza/concilia/prepara cobrança; **não** altera plano de contas estrutural, **não** reabre período fechado, **não** exclui lançamento conciliado sem aprovação de ADMIN |
| Vendedor      | `SALES`                 | Só o necessário das próprias propostas/cobranças; **sem** custo/margem/saldo/DRE/caixa/extrato                                                                                                        |
| Técnico       | `SUPPORT`               | **Sem financeiro** — API retorna 403 (spec 048)                                                                                                                                                       |
| Leitura       | `VIEWER`                | Só o liberado; por padrão **sem** financeiro sensível                                                                                                                                                 |

**Tenant-first:** toda operação carrega `tenantId` + RLS (constituição §2). Além
do papel, **permissões granulares por função** configuráveis por colaborador
(ver `matriz-permissoes.md`). Decisão final sempre no backend por
`tenant + usuário + papel + permissão`.

---

## 4. Requisitos funcionais (visão de produto; detalhe por fatia)

Numeração estável para rastrear em `tasks.md`/PRs. Critérios de aceite
verificáveis entram na spec/tasks da fatia que os implementa.

### RF-01 — Contas e caixa físico

Cadastro de contas (banco/agência/conta mascaradas, tipo corrente/poupança/
aplicação/carteira digital/caixa físico, saldo inicial com data, BRL,
ativo/inativo). Caixa físico com abertura, sangria, suprimento, conferência e
fechamento diário, diferença registrada com justificativa. Saldo
**realizado/previsto/disponível** calculado no backend. Fechamento impede edição
retroativa; correção só por ajuste/estorno auditado.

### RF-02 — Plano de contas e categorização

Plano de contas hierárquico editável (receita, custo, despesa, imposto,
investimento, transferência, patrimonial). Cada lançamento tem categoria, centro
de custo opcional, cliente/fornecedor opcional, origem (proposta/OS/fatura),
forma de pagamento, conta/caixa, vencimento, competência e data de
pagamento/recebimento. Categorização automática é **sugestão**; o backend/usuário
autorizado confirma; IA nunca decide sozinha. Categoria usada **não** se exclui —
só inativa.

### RF-03 — Contas a pagar e a receber

Lançamentos únicos, parcelados e recorrentes com vencimento, competência, valor,
desconto, juros/multa (quando aplicável), status e baixa total/parcial.
**Proposta aceita** e **OS concluída** geram conta a receber **uma única vez**
com chave de origem idempotente (sem duplicar fatura em reenvio/repetição).

### RF-04 — Formas de pagamento e simulação de maquininha

PIX, dinheiro, débito, crédito (com simulação de taxa por parcela, valor líquido
e data prevista de recebimento), boleto e transferência. Taxas e líquido
**calculados no backend**. Cobrança com envio humano aprovado.

### RF-05 — Conciliação bancária

Importar extrato OFX/CSV/CNAB com prévia, validação, dedupe por hash/id externo,
idempotência de importação e relatório de linhas aceitas/recusadas. Conciliação
manual + sugestões (valor/data/documento/descrição/conta) que **não baixam
sozinhas**. Estados: não conciliado, sugerido, conciliado, divergente, ignorado
(com justificativa). Desfazer gera auditoria e não apaga o extrato.
**Transferência entre contas próprias não vira receita/despesa no DRE.**
Diferença de centavos, tarifa, juros e estorno bancário tratados e testados.

### RF-06 — DDA (import/manual)

Registrar boletos apresentados ao pagador (pagador, beneficiário, banco, linha
digitável/código de barras mascarado, valor, vencimento, documento, status).
Importação manual/arquivo primeiro; **integração bancária real só em fase
futura**. DDA não paga sozinho: gera **conta a pagar pendente de conferência**;
baixa exige ação de usuário autorizado + conciliação. Dedupe por
identificador/documento/hash.

### RF-07 — Relatórios, gráficos e DRE

Agregação no servidor: fluxo realizado/previsto, a pagar/receber, inadimplência,
receitas/despesas por categoria/cliente/fornecedor/serviço, resultado por
período, saldo por conta/caixa, conciliação pendente. DRE gerencial mensal/por
período com rótulo explícito de **competência vs caixa**. Filtros obrigatórios
(período, categoria, conta/caixa, forma, status, cliente/fornecedor, centro de
custo, origem, conciliado/não). Gráficos legíveis desktop/mobile com estado
vazio honesto. Exportação CSV/PDF dos **mesmos números do backend**, com
permissão e auditoria de exportação.

**ROI (retorno sobre investimento)** é métrica explícita deste relatório
(decisão de Carlos), calculada na hora — `(receita atribuída − custo
atribuído) ÷ custo atribuído` — nos grãos: por **cliente**, por **centro de
custo**, por **investimento** (categorias `INVESTMENT`) e por **OS/serviço**,
este último **por cliente e geral (consolidado)**. ROI por OS depende da
atribuição de receita/custo à OS pelo **vínculo de origem**
(`origin_type`/`origin_id`), ligado na Fatia 3 — os campos já nascem em
`finance_entries` na Fatia 2. ROI é **derivado, nunca campo guardado**, e sua
precisão depende de os custos serem de fato lançados e atribuídos ao mesmo
grão (receita sem custo lançado = ROI distorcido). Gated por `FIN_VIEW_DRE`.

### RF-08 — Telas do menu Financeiro

Visão geral, lançamentos, contas/caixas, plano de contas, conciliação, DDA,
relatórios e DRE. Permissão imposta no backend; frontend só apresenta/esconde.
Status com texto (não só cor), R$ formatado, datas `America/Sao_Paulo`,
mensagens de erro acionáveis. Nada sensível em URL, log do frontend ou
`localStorage`.

### RF-09 — Permissões granulares por colaborador

Além do papel, Carlos habilita/desabilita por usuário: ver, lançar, editar,
baixar, estornar, conciliar, fechar caixa, gerenciar contas, gerenciar plano de
contas, ver DRE, exportar. Decisão final no backend. Ver `matriz-permissoes.md`.

---

## 5. Requisitos não funcionais

| ID     | Categoria           | Requisito                                                                                                                                                                                         |
| ------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RNF-01 | Multi-tenant        | `tenantId` em toda entidade financeira; **RLS `ENABLE`+`FORCE` + policy `tenant_isolation`** na mesma migration de nascimento (padrão `20261227010000_idempotency_records`)                       |
| RNF-02 | Backend fonte única | Permissões, validações, cálculos, conciliação, DRE, saldos, transições e idempotência só no backend; frontend nunca decide valor/permissão/saldo                                                  |
| RNF-03 | Idempotência        | Reusar `idempotency_records` + `IdempotencyService` (`execute`/`executeCreate`) e outbox com `event_id` determinístico; importação/DDA/baixa/estorno/conciliação/fechamento não duplicam em retry |
| RNF-04 | Dinheiro sem float  | `Decimal(15,2)` (padrão do projeto, igual a `invoices`/`payments`); arredondamento financeiro no backend; testes de centavos                                                                      |
| RNF-05 | Auditoria           | Toda escrita financeira auditada (ator, tenant, origem, ação, entidade, resultado; **antes/depois** nas mutações de dinheiro), sem secret/dado bancário sensível                                  |
| RNF-06 | Segurança de rota   | Rota autenticada nova nasce fechada; `@Roles` explícito; acesso negado provado **direto na API**, não só escondendo botão (spec 048)                                                              |
| RNF-07 | Fuso/moeda          | Regras em `America/Sao_Paulo`; BRL; competência/vencimento/pagamento separadas                                                                                                                    |
| RNF-08 | Eventos             | Novos eventos de domínio registrados em `docs/events/catalog-v0.md`; publicados via outbox                                                                                                        |
| RNF-09 | Compatibilidade     | Evolução de `invoices`/`payments` só aditiva/compatível, com backfill idempotente e rollback; **nunca** apagar coluna/tabela em uso na mesma entrega                                              |

---

## 6. Integrações e camadas afetadas

- [x] Frontend (`frontend/`) — telas e apresentação
- [x] Backend API (`backend/`) — toda a regra
- [x] Workers (`workers/`) — consumo de eventos financeiros (se necessário)
- [ ] AI (`ai-services/`) — só sugestão de categorização (nunca decisão final)
- [ ] n8n — só orquestração se houver (sem regra financeira)
- [ ] Chatwoot — não
- [x] Infra (`infrastructure/`) — migrations + re-grant `crm_app` (delivery)

Eventos novos (rascunho, a registrar no catálogo): `finance.account.created`,
`finance.entry.created`, `finance.entry.settled`, `finance.entry.reversed`,
`finance.statement.imported`, `finance.reconciliation.matched`,
`finance.dda.imported`, `finance.period.closed`. Nomenclatura final na fatia
que publicar cada um.

---

## 7. Divergências entre o pedido e o código real (PARAR e decidir)

Levantadas por leitura de código/specs (EDD). Cada uma precisa da decisão de
Carlos antes de a fatia correspondente ser implementada.

**D-01 — “Recebimentos já existem; reutilize” ≠ financeiro genérico.**
O que existe é **só recebível** (fatura de valor único + pagamentos). **Não há**
contas a pagar, lançamento genérico, parcelas, recorrência, conta bancária,
plano de contas, conciliação nem DDA. `Invoice` não tem parcelas nem categoria.
→ Decisão: adotar um **backbone de lançamentos novo** (`finance_entries`, a
pagar/receber, parcelado/recorrente) e **ligar** a fatura de proposta/OS a ele
**1:1 sem duplicar** (a fatura continua sendo o recebível de origem comercial, e
vira/gera um lançamento com `origin_key` idempotente). Ver `modelo-de-dados.md`
§Decisão-A. Alternativa (estender `invoices` para cobrir a pagar) é pior:
polui o recebível comercial. **Recomendado: backbone novo.**

**D-02 — Dinheiro: centavos vs Decimal.**
O pedido aceita “centavos inteiros ou Decimal”. O projeto usa `Decimal(15,2)`
em `invoices`/`payments`/`contracts`/`proposals`. → **Recomendado: manter
`Decimal(15,2)`** em todo o financeiro (consistência, sem conversão, sem float).
Confirmar.

**D-03 — Permissões granulares por colaborador não existem.**
`backend/src/identity/roles.ts` (`ROLE_PERMISSIONS`) é **matriz de exibição**
(rótulos fixos por papel), não armazenamento por usuário. Não há tabela de
permissão por usuário nem checagem granular no backend. → É **novo**
(`finance_user_permissions` + guard granular). Ver `matriz-permissoes.md`.

**D-04 — MANAGER e baixa/pagamento.**
Hoje `pay`/`payments`/`reopen` são **ADMIN only** (`finance.controller.ts`).
O pedido diz que MANAGER “lança, categoriza, concilia e prepara cobrança”.
“Lançar” e “conciliar” incluem **baixar** (registrar pagamento)? → Decisão de
Carlos: MANAGER pode **baixar/conciliar** (sim/não), lembrando que ele **não**
reabre período fechado nem exclui lançamento conciliado sem ADMIN. Proposta
default na matriz: MANAGER pode lançar/categorizar/conciliar/baixar **parcial e
total**, mas **estorno** e **reabertura/reabrir período** ficam ADMIN.

**D-05 — Auditoria “antes/depois”.**
`OperationAuditInterceptor` (`backend/src/audit/operation-audit.interceptor.ts`)
audita **toda** escrita autenticada (ator, entidade, origem crm/slatec,
resultado, IP), mas **não** grava valores antes/depois (não lê o corpo, por
desenho). O `AuditAction` enum só tem CREATE/UPDATE/DELETE/LOGIN/EXPORT/WEBHOOK.
→ Para baixa/estorno/conciliação/fechamento, adicionar **auditoria de domínio
explícita** com `antes/depois` (valor, estado, saldo) na `metadata`, sanitizada
pela regra existente (`sanitizeAuditMetadata`). Decidir: estender o enum
(ex.: `SETTLE`, `REVERSE`, `RECONCILE`, `CLOSE`) ou usar `UPDATE` +
`metadata.action`. **Recomendado: `UPDATE` + `metadata.action`** (sem migration
de enum; o interceptor e a tela de auditoria/spec 051 já leem `metadata`).

**D-06 — Idempotência já existe e está LIGADA em produção.**
Núcleo `idempotency_records` + `IdempotencyService` implementado (spec 061
fatias 0–5), `IDEMPOTENCY_REQUIRE_KEY` **ligado em prod**. O financeiro atual já
usa (`createIdempotent`, `markPaidIdempotent`, etc.). → Rotas novas
(importação, DDA, baixa, conciliação, fechamento) **plugam** nesse núcleo; não
criar outro. Importação de arquivo deve usar `operation_id` estável +
`file_hash` no fingerprint.

**D-07 — Caixa físico: existe de fato?**
Abertura/sangria/suprimento/fechamento de gaveta pressupõe caixa físico em uso.
Confirmar se a Inova TI opera caixa físico hoje (senão, a Fatia 5 pode ser
adiada/simplificada). A modelagem já prevê, mas a prioridade depende de Carlos.

---

## 8. Decisões que dependem de Carlos (entrada para as próximas fatias)

1. **D-01 backbone de lançamentos** (recomendado: tabela nova ligada à fatura).
2. **D-02 Decimal(15,2)** (recomendado: manter).
3. **D-04 MANAGER pode baixar/conciliar?** (proposta: sim; estorno/reabertura
   só ADMIN).
4. **D-05 forma da auditoria antes/depois** (recomendado: metadata.action).
5. **Plano de contas inicial** (árvore de categorias da Inova TI) — necessário
   para seed e para o DRE fazer sentido.
6. **Centros de custo iniciais** (se usará; quais).
7. **Taxas reais da maquininha** por bandeira/parcela e dias de liquidação —
   para a simulação de crédito/débito (RF-04).
8. **Banco/provedor DDA e integração bancária** — fase futura; só definir que
   agora é import/manual.
9. **Caixa físico** (D-07) — usa ou não; prioridade da Fatia 5.
10. **Prioridade das fatias 2–8** e se para para revisão ao fim de cada uma.

### Já decididas por Carlos

- **D-01/D-02/D-04/D-05** aprovadas na revisão da Fatia 1: backbone de
  lançamentos novo; `Decimal(15,2)`; MANAGER lança/baixa/concilia (estorno e
  reabertura só ADMIN); auditoria antes/depois via `metadata.action`.
- **D-08 ROI (2026-12-29):** relatório explícito na fatia de relatórios/DRE
  (**Fatia 7**), em **todos os grãos** — cliente, centro de custo, investimento
  e **OS (por cliente e geral)**. ROI por OS exige o vínculo de origem da
  Fatia 3; `finance_entries` já nasce (Fatia 2) com
  `origin_type/origin_id/origin_key`. Ver RF-07.
- **Nomes das rotas backend** (`/api/v1/finance/{accounts,chart-accounts,
cost-centers,entries,permissions}`) mantidos — consistentes com o padrão
  em inglês do CRM (`invoices`, `service-orders`). Sem tratativa de frontend
  nesta fase.

---

## 9. Plano em fatias (pequenas e revisáveis; PARAR ao fim de cada, se Carlos pedir)

| Fatia        | Entrega                                                                                                                | Reaproveita                                                                            | Cria                                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **1 (esta)** | Spec + modelo de dados + matriz de permissões                                                                          | specs 005/054/061/048/051/068; schema; finance module                                  | 3 documentos                                                                                                                                |
| 2            | Contas/caixas + plano de contas + lançamentos a pagar/receber (CRUD + RLS + permissões + auditoria + idempotência)     | núcleo idempotência, RLS pattern, audit interceptor                                    | `finance_accounts`, `finance_chart_accounts`, `finance_cost_centers`, `finance_entries`, `finance_installments`, `finance_user_permissions` |
| 3            | Baixas + formas de pagamento (maquininha) + integração recebimentos/proposta/OS (geração idempotente única)            | `invoices`/`payments`, `registerPaymentInTx`, conversão proposta→OS                    | `finance_settlements` (ou evolução de `payments`), `finance_card_fee_rules`, origem idempotente                                             |
| 4            | Extrato + conciliação bancária (import OFX/CSV/CNAB, estados, sugestões)                                               | núcleo idempotência (file_hash), outbox                                                | `finance_statement_imports`, `finance_statement_lines`, `finance_reconciliations`, `finance_categorization_rules`                           |
| 5            | Caixa físico com fechamento (abertura/sangria/suprimento/conferência/fechamento)                                       | contas                                                                                 | `finance_cash_movements`, `finance_period_closings`                                                                                         |
| 6            | DDA import/manual (sem integração bancária real)                                                                       | núcleo idempotência, contas a pagar                                                    | `finance_dda`                                                                                                                               |
| 7            | Relatórios + gráficos + DRE + **ROI** (cliente/centro/investimento/OS, por cliente e geral) + filtros + export CSV/PDF | `reports` module, `receivablesSummary`, auditoria EXPORT, vínculo de origem da Fatia 3 | agregações no servidor; telas                                                                                                               |
| 8            | Revisão final de segurança/RLS/idempotência/auditoria/doc + gate                                                       | tudo                                                                                   | evidências                                                                                                                                  |

Cada fatia: **TDD** (teste vermelho → verde → evidência), **EDD** (build,
typecheck, lint, migration em banco de teste, PostgreSQL real para RLS),
**Quality Gate PASS** antes de DONE, PR draft **sem merge/deploy** até aprovação
de Carlos.

---

## 10. Guardrails e aprovações

- [x] Humano no loop: cobrança ao cliente, estorno, reabertura, fechamento,
      exclusão de lançamento conciliado — ação humana autorizada.
- [x] Novos eventos RabbitMQ → registrar em `docs/events/catalog-v0.md`.
- [x] n8n só orquestra; IA só sugere categoria (nunca baixa/concilia/categoriza
      final sozinha).
- [x] Quality Gate PASS antes de marcar qualquer fatia implementada.
- [x] Sem `.env`/secret no repo; sem credencial/chave bancária/certificado em
      chat, log ou auditoria.
- [x] Sem merge, deploy, publicação ou envio a cliente sem aprovação de Carlos.

---

## 11. Critérios de aceite da Fatia 1 (esta entrega)

- [x] Estado real do repositório inspecionado e citado (schema, finance module,
      RLS, idempotência, auditoria, papéis, specs 005/054/061/048/051/068).
- [x] Spec com escopo, fora de escopo, papéis, RF, RNF, guardrails e plano em
      fatias.
- [x] Modelo de dados com existente vs. novo, RLS, índices, dinheiro Decimal,
      competência/vencimento/pagamento (`modelo-de-dados.md`).
- [x] Matriz de permissões por papel + granular, com testes de acesso negado
      (`matriz-permissoes.md`).
- [x] Divergências entre pedido e código expostas com evidência (seção 7).
- [x] Decisões que dependem de Carlos listadas (seção 8).
- [ ] **Aprovação de Carlos / Ipê para seguir para a Fatia 2.** ← próximo passo.

Sem garantia além da evidência: esta spec foi validada por leitura de código e
specs; **nada foi executado em banco, navegador ou instituição real** nesta
fatia.

---

## 12. Dependências e referências

- Specs: [`005-financeiro`](../005-financeiro/spec.md),
  [`054-recebimentos-cobranca`](../054-recebimentos-cobranca/spec.md),
  [`061-idempotencia-por-rota`](../061-idempotencia-por-rota/spec.md),
  [`048-support-tecnico-restrito`](../048-support-tecnico-restrito/spec.md),
  [`051-auditoria-completa`](../051-auditoria-completa/spec.md),
  [`068-validacao-visual-auditoria-slatec-financeiro`](../068-validacao-visual-auditoria-slatec-financeiro/spec.md).
- Constituição `.specify/memory/constitution.md`; baseline `.specify/memory/baseline.md`.
- Padrão RLS: `backend/prisma/migrations/20261227010000_idempotency_records/migration.sql`.
- Núcleo idempotência: `backend/src/idempotency/` (`IdempotencyService`).
- Auditoria: `backend/src/audit/` (`AuditService`, `OperationAuditInterceptor`).

## Histórico de revisões

| Versão | Data       | Autor        | Alteração                            |
| ------ | ---------- | ------------ | ------------------------------------ |
| 0.1    | 2026-12-28 | Agente Build | Fatia 1: spec inicial (só documento) |
