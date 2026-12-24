# Spec 040 — SLA de atendimento com protocolo

Aprovado por Carlos em 2026-12-24 ("Sim, pode prosseguir com o SLA"), a partir
do plano `plano-sla-protocolo-inova-ti.md`. Entrega em PR draft, sem merge e
sem deploy nesta etapa.

## Objetivo

Protocolo único por atendimento, relógio de SLA em horário comercial, três
marcos (primeira resposta, diagnóstico, resolução), prazos configuráveis
avulso vs. contrato com snapshot por atendimento, alertas no Telegram,
painel do gestor, prazos do técnico e relatório mensal por contrato.

**Medição interna primeiro:** os prazos nascem como meta interna. Nada é
prometido ao cliente nesta entrega; a recomendação registrada é medir
2 semanas internamente antes de anunciar SLA ao cliente.

## Escopo

- Protocolo `INV-AAAAMMDD-NNNN` gerado só no backend, sequencial por tenant
  e dia (America/Sao_Paulo), nunca reutilizado (cancelado mantém o número).
  Único por tenant (constraint no banco). Busca por protocolo na API.
- Atendimento SLA ligável a empresa, contato, conversa, evento da agenda,
  contrato e técnico responsável; canal de entrada registrado
  (site/WhatsApp/Telegram/Instagram/manual).
- Relógio só em horário comercial (seg–sex 8h–18h30, sáb 8h30–12h30,
  America/Sao_Paulo), pausado automaticamente nos bloqueios de empresa da
  agenda (`serviceType=BLOCK` sem técnico, mesma fonte do `/agendar`) e em
  pausas auditadas (aguardando cliente/peça/aprovação, com motivo e autor).
- Políticas configuráveis por tipo de cliente (avulso/contrato) × prioridade
  (crítica/alta/normal/baixa), editáveis depois sem refazer o sistema
  (API `PUT /sla/policies`, só ADMIN/MANAGER/SUPER_ADMIN). Padrões iniciais
  são os da seção 3 do plano. Cada atendimento grava snapshot dos prazos
  vigentes na abertura; alterar a política não muda atendimento aberto.
  Plantão fora de horário (`afterHours`) é configurável por política e nasce
  desligado para todos, inclusive crítica de contrato (decisão reversível
  pela configuração, sem código novo).
- Marcos com prazo próprio: primeira resposta, diagnóstico, resolução.
  Estados calculados no backend: `OK`, `ATENCAO` (≥50%), `EM_RISCO` (≥80%),
  `VENCIDO` (>100% sem cumprir), `CUMPRIDO`, `CUMPRIDO_COM_ATRASO`,
  `PAUSADO`. Cumprir um marco não zera os outros.
- Auditoria em `sla_events`: abertura, troca de prioridade (com motivo),
  atribuição, pausa/retomada, marcos, cancelamento e alertas disparados.
- Alertas Telegram em 50%, 80% e no vencimento de cada marco, pelo bot já
  existente (@InovaCRMAtendimentoBot) reusando `TELEGRAM_BOT_TOKEN` e
  `TELEGRAM_BOOKING_NOTIFY_CHAT_ID` já configurados para a agenda — nenhum
  secret novo. Sem as variáveis, é no-op logado (nunca imprime segredo,
  nunca derruba a operação). Deduplicação por evento gravado + índice único
  parcial. Verificação periódica por cron (10 min) e endpoint manual.
- Painel do gestor (`GET /sla/panel`): vencidos, em risco, atenção e em dia,
  com protocolo, cliente, técnico, prioridade e prazo projetado.
  Prazos do técnico (`GET /sla/my`): só os próprios atendimentos.
- Relatório mensal (`GET /sla/reports/monthly?month=AAAA-MM`): por empresa
  com contrato — atendimentos, cumprimento por marco, tempo útil médio,
  pausas e vencimentos.
- Frontend mínimo: página `/sla` (painel do gestor; técnico vê os próprios
  prazos) só apresentando o que a API calcula. Sem tocar arquivos da frente
  foto/assinatura (`FieldAppClient`, `field-execution.*`).

## Fora de escopo

- Link público de consulta do cliente sem login (etapa seguinte; o protocolo
  já nasce pronto para isso).
- Prometer prazo ao cliente, cobrança/multa por descumprimento.
- Abertura automática de SLA a partir de conversa/agendamento (a API aceita
  os vínculos; a automação por canal é etapa seguinte).
- Retomada automática de pausa por resposta do cliente no canal (pausa é
  manual auditada nesta entrega).

## Regras e segurança (backend é a única fonte)

- Toda regra, permissão e validação no backend; frontend só apresenta.
- Matriz de papéis aplicada na API (`@Roles` + escopo no service):
  abrir — SUPER_ADMIN/ADMIN/MANAGER/SALES/SUPPORT; painel e relatório —
  SUPER_ADMIN/ADMIN/MANAGER/VIEWER; meus prazos — técnico (SUPPORT) e
  gestores; detalhe — gestor/viewer veem o tenant, SUPPORT só o atribuído a
  ele, SALES só o que abriu; marcos/pausa — gestor ou técnico atribuído;
  prioridade — gestor ou técnico atribuído, com motivo; atribuir/cancelar e
  editar políticas — só gestor (SUPER_ADMIN/ADMIN/MANAGER). VIEWER não escreve.
- Tabelas novas (`sla_policies`, `sla_tickets`, `sla_pauses`, `sla_events`,
  `sla_protocol_sequences`) nascem na mesma migration com RLS ativa e
  forçada, política `tenant_isolation` e grants mínimos ao `crm_app`
  (NOSUPERUSER/NOBYPASSRLS). Migration aditiva, sem alterar tabela existente.

## Critérios de pronto e como cada um é provado

1. Relógio correto — testes unitários TDD (`sla-clock.spec.ts`): virada de
   dia, fim de semana, sábado meio período, bloqueio de empresa, pausa,
   plantão, prazo projetado cruzando fim de semana.
2. Protocolo único e sequencial — teste de service (sequência incrementa,
   cancelado não reutiliza) + constraint única `(tenant_id, protocol)`.
3. Snapshot/histórico — teste: alterar política depois da abertura não muda
   os prazos do atendimento já aberto; atendimento novo usa o valor novo.
4. Acesso negado direto na API — testes (`sla-access-denied.spec.ts`):
   SUPPORT não lê atendimento de outro técnico nem edita política; SALES não
   lê atendimento alheio; VIEWER não abre nem pausa; técnico não pausa
   atendimento de outro.
5. RLS real — Postgres temporário como `crm_app`: tenant A não lê nem
   escreve linhas do tenant B nas 5 tabelas; escrita cruzada recusada.
6. Alertas 50/80/vencimento sem duplicar — teste do verificador com
   notificador falso; sem env, no-op.
7. Build de produção backend e frontend + typecheck + suíte completa verdes
   no commit proposto; Quality Gate e secret scan do PR acompanhados.
