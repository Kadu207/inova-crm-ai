# Spec 054 — Recebimentos, quitado, alertas e cobrança

## Objetivo

Carlos identifica cada recebimento como quitado, parcial, aberto ou vencido,
marca recebido/quitado ou reabre, recebe alertas de vencimento/atraso e gera
cobrança pronta para enviar ao cliente.

## Escopo

- Backend é a única fonte de regra; frontend só apresenta e chama a API.
- Sem tabela nova: usa `invoices` + `payments` existentes, já com RLS.
- Saldo = valor - pagamentos COMPLETED, calculado no backend.
- Estado derivado: QUITADO, PARCIAL, ABERTO, VENCIDO, RASCUNHO, CANCELADO.
- Registrar pagamento parcial/total com forma: **dinheiro, Pix ou conta bancária**
  (transferência), data e referência; Pix/transferência exigem **conta/chave
  destino** informada e gravada no pagamento; dinheiro não exige destino.
  Excesso recusado. Migration aditiva: enum `CASH` + coluna
  `payments.destination_account` (RLS existente herdada).
- Marcar quitado cria pagamento do saldo; reabrir estorna pagamentos (REFUNDED)
  e volta para SENT/OVERDUE conforme vencimento, com evento de auditoria/outbox.
- Resumo: total aberto, vencido, recebido, parcial e contagens.
- Cobrança: gera mensagem pt-BR com cliente, número, saldo e vencimento,
  marca invoice SENT (se aprovada/vencida) e publica `invoice.charge_generated`.
  Envio ao cliente continua humano (WhatsApp/e-mail), sem disparo automático.
- Alertas: varredura diária (cron) + disparo manual; vencendo em até 3 dias ou
  vencido gera evento `invoice.receivable_alert` e alerta Telegram ao gestor
  pelo bot existente, sem secret novo; sem env é no-op logado.
- Permissões: ADMIN/MANAGER leem e cobram; só ADMIN registra pagamento,
  quita e reabre. SUPPORT/SALES/VIEWER negados direto na API (matriz existente).

## Fora de escopo

- Gateway/PIX com QR, boleto bancário, juros/multa automáticos, envio
  automático ao cliente e baixa bancária. Ficam para fatia posterior.

## Critérios de pronto (provados por teste)

1. Pagamento parcial mantém saldo e estado PARCIAL; total quita com paidAt.
2. Pagamento acima do saldo, zero/negativo ou em rascunho/cancelado é recusado.
3. Reabrir estorna e volta a aberto/vencido; quitar de novo funciona.
4. Vencido é derivado por dueDate mesmo se status gravado for SENT.
5. Resumo soma aberto/vencido/recebido corretamente.
6. Cobrança de quitado é recusada; de aberto gera mensagem com saldo.
7. Alerta só para aberto vencendo/vencido, nunca quitado/cancelado.
8. Acesso negado direto na API para SUPPORT/SALES/VIEWER.
