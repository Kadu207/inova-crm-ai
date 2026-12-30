# Spec 074 — Gráficos pizza e barras no Dashboard do CRM

Pedido de Carlos (2026-12-29): "Em Dashboard do CRM quero que tenha
gráficos pizza e barras".

## Desenho

- Novo endpoint somente leitura `GET /dashboard/charts`, na mesma classe
  e mesmos papéis do Dashboard atual (ADMIN, MANAGER, SALES, VIEWER).
  SUPPORT (técnico) continua negado direto na API — regra no backend,
  frontend só apresenta. Sem tabela nova, sem migration (RLS existente
  das tabelas lidas não muda; toda consulta filtrada por `tenantId` do
  contexto, nunca do corpo/query).
- Agregação, rótulos pt-BR, percentuais, ordenação, normalização de
  canal e bucket mensal são calculados no backend. Frontend só desenha
  (geometria SVG/CSS), sem recalcular percentual nem regra.
- Quatro gráficos:
  1. Pizza — Leads por status (todos os status do enum, na ordem do
     funil, com valor e percentual; zeros incluídos na legenda).
  2. Pizza — Conversas por canal (canal normalizado no backend:
     variantes WhatsApp/Telegram/Web/Instagram/Facebook/e-mail/SMS
     fundidas; nulo/vazio = "Não informado"; ordenado desc, no máximo
     7 fatias + "Outros" agregando o restante).
  3. Barras — Leads criados nos últimos 6 meses (mês corrente
     inclusive, fuso America/Sao_Paulo, meses sem lead = barra zero,
     rótulo `mmm/aa`).
  4. Barras — Ordens de serviço por status (todos os status do enum,
     na ordem operacional, zeros incluídos).
- Sem biblioteca nova de gráficos: pizza em SVG e barras em CSS no
  frontend (sem dependência/lockfile novos), legenda com valor e
  percentual vindos do backend, estado vazio quando total = 0,
  acessível (`role="img"` + `aria-label`, legenda em lista).
- Idempotência: GET somente leitura, repetição não altera estado
  (classe A da spec 061); nenhuma escrita, nenhum dado pessoal novo
  exposto (só contagens agregadas do tenant).
- Fora de escopo: filtro de período escolhido pelo usuário, gráfico de
  propostas/financeiro (sistema financeiro está com o Claude Code),
  exportação de gráfico, tempo real.

## Critério de pronto

TDD falhando antes: agregação/percentual/ordenação de leads por status;
fusão de canais e teto 7+Outros; bucket de 6 meses com zero-fill e
fronteira de fuso; OS por status na ordem; toda consulta com tenantId
do contexto; SUPPORT negado no novo handler direto no guard.
Frontend: geometria da pizza (fatia única = círculo, fatias somam
360°) e altura das barras (máximo = 100%, zero = 0) testadas.
Suíte backend relevante + frontend + typecheck/builds verdes.
Sem merge/deploy sem Carlos presente; reteste visual dele após deploy.

## Ampliação (2026-12-29, mesmo pedido): relatórios completos

- `GET /reports/overview?from&to` (período existente: padrão 30 dias,
  máximo 366, inválido = 400 antes de consultar), mesmos papéis dos
  relatórios atuais (ADMIN, MANAGER, SALES, SUPER_ADMIN; SUPPORT e
  VIEWER negados direto na API). Tudo agregado no backend, tenant do
  contexto, soft-delete respeitado onde existe.
- Séries do período: leads por status e por origem; conversas por
  canal (normalizado, teto 7+Outros) e por status; propostas por
  status com valor somado; OS por status com valor e por tipo;
  atendimentos (agenda, por `startsAt`) por status e por técnico
  (nome resolvido no tenant, sem técnico agrupado, teto 7+Outros);
  tendência leads × conversas criados por dia (período ≤ 62 dias) ou
  por mês (> 62), fuso America/Sao_Paulo, zero-fill; totais do período.
- Sem valores de faturas/recebimentos aqui: financeiro é ADMIN/MANAGER
  (e o sistema financeiro completo está com o Claude Code) — relatório
  comercial/operacional não vaza valor financeiro para SALES.
- CSV `overview` no export existente, formato longo
  `section,key,label,value,percent,amount,from,to`.
- Tela Relatórios: totais do período + pizza/barras de todas as séries
  acima e dos 4 relatórios existentes (pipeline, conversão, receita,
  SLA), mantendo filtro de período e CSV por relatório + CSV completo.
- Dashboard mantém os 4 gráficos da parte inicial.
