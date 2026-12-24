# Spec 043 — Técnicos participantes da agenda pública (fail-closed)

## Problema (evidência, 2026-12-24)

Conferência em produção: em "Técnicos participantes" nenhum dos dois técnicos
(Admin Inova TI e Nicolas Henrique) estava marcado e mesmo assim `/agendar`
oferecia horários. Causa no backend (`calendar.service.ts`, main
`113eaef8adb0`): com `technicianIds` vazio, `publicAvailability` e
`publicBookingRequest` substituíam a lista por **todos os usuários do tenant**
(sem filtro de papel nem de `isActive`). Com 2 usuários a capacidade coincidia
com 2, mas criar um usuário comercial/visualizador/inativo inflaria a
capacidade e desmarcar todos não fecharia a agenda — a tela dizia uma coisa e
a regra fazia outra. O fallback existia no código e em teste, mas não estava
documentado como decisão; a regra documentada é "horário livre se pelo menos
um técnico participante estiver livre".

## Regra (backend, única fonte)

- Capacidade pública = exatamente `technicianIds` salvos na configuração.
- Lista vazia => nenhum horário oferecido e solicitação pública recusada
  (409, sem criar contato/lead/evento). Fail-closed.
- Fora de escopo: papéis/`isActive` de quem pode ser marcado, confirmação
  escolhendo técnico não participante, constraint de conflito no banco.

## Critério de pronto

- Teste falhando antes (2 casos: grade e solicitação sem participantes),
  verde depois; suíte do calendar, typecheck e build do backend verdes.
- Sequência obrigatória de publicação: **primeiro** marcar os dois técnicos
  em /agenda > Disponibilidade pública e salvar e conferir `/agendar`;
  só depois merge/deploy. Deployar antes fecha a página pública.
