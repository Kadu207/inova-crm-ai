# Spec 073 — Pelo menos dois meios de pagamento (proposta e OS)

Decisão de Carlos (2026-12-29): proposta precisa oferecer pelo menos dois
meios de pagamento, independente de quais sejam (Pix, dinheiro, débito,
crédito com simulação de taxa da máquina, boleto, transferência, outro).

## Desenho
- `paymentOptions` JSON anulável em `proposals` e `service_orders`
  (tabelas existentes com RLS tenant_isolation; coluna herda política).
  Item: `{method, installments, cardFeePercent, feeBearer}`.
- Backend é a única fonte: normaliza/valida (2–6 opções, meios distintos,
  crédito/boleto 1–21 parcelas, demais parcela única, taxa só em cartão),
  portão submit/approve/send exige ≥2 meios distintos e taxa informada em
  cada cartão; simulações calculadas no backend por opção.
- Compatibilidade: campos singulares legados espelham a primeira opção;
  registro legado com 1 meio lê como 1 opção e não passa no portão até
  completar o segundo (diretor pode completar em APPROVED).
- Taxa/quem absorve: só diretor/gestor altera (SALES 403 direto na API).
- Conversão proposta→OS copia as opções; OS manual aceita/edita opções
  (comercial; taxa só diretor/gestor) e presenter/PDF/público mostram
  todas as opções, líquido/taxa interna só para comercial.
- Frontend só apresenta: editor com adicionar/remover opção (mínimo visual
  2 linhas), resumo público/PDF lista cada meio com total/parcelas.
- Idempotência: PATCH repetido mesmo estado sem auditoria dupla (herda
  spec 072); conversão repetida não duplica OS/opções.
- Migration aditiva; backfill de paymentOptions a partir do singular
  existente (1 opção), sem inventar segundo meio.

## Critério de pronto
TDD falhando antes: 1 meio não passa no portão; 2 distintos passam;
duplicado recusado; cartão sem taxa no portão; SALES não altera taxa;
conversão copia; OS manual grava/apresenta; simulações por opção.
Suíte backend relevante + frontend + builds verdes. Sem merge/deploy
sem Carlos presente.
