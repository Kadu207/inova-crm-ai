# Spec 038 — Telas do app do técnico (híbrido A/B)

Decisão de Carlos (2026-12-24): híbrido — layout A claro em linha do tempo
para técnico/cliente, layout B painel de comando para gestor.

## Entrega

- `/app-tecnico` no CRM: agenda de campo de 7 dias via
  `GET /calendar/field/appointments` (técnico só vê os próprios, regra no
  backend), detalhe via `GET /calendar/events/:id/field`.
- Layout A: fundo claro, próximo atendimento em destaque laranja, linha do
  tempo, botões grandes para uso na rua com uma mão.
- Layout B: grafite, indicadores (hoje/concluídos/próximo/semana) e tabela
  da equipe. Alternância manual A/B; padrão por papel (SUPPORT=A,
  ADMIN/MANAGER=B). Apresentação apenas — permissão é do backend.
- Execução: transições a caminho → em atendimento → concluído/não realizado,
  checklist marcável, notas, materiais, foto antes/durante/depois
  (câmera/galeria), assinatura desenhada no canvas + nome ou justificativa
  de ausência, motivo obrigatório em não realizado. Concluir só libera com
  checklist obrigatório completo + assinatura desenhada salva/justificativa
  (espelho de UX; backend recusa de qualquer forma). Detalhe da fatia em
  `foto-assinatura.md`: upload validado por bytes no backend, download
  autorizado sem caminho de storage, offline bloqueia foto/assinatura com
  aviso honesto (arquivo não entra na fila; desenho fica na tela).
- Offline: transição sem rede entra em fila local com `idempotencyKey` e
  `occurredAt`, reenviada ao voltar a conexão; recusa 4xx do backend sai da
  fila e é mostrada. Reenvio idempotente já é garantido pelo backend.
- Gestor: define checklist do atendimento e gera/revoga link do cliente.
- Permissão (correção 2026-12-24): acesso ADMIN/MANAGER/SUPPORT
  (+SUPER_ADMIN) no menu e nas rotas; gestão (checklist/link)
  ADMIN/MANAGER; execução em campo ADMIN/SUPPORT — MANAGER não vê mais
  ações de execução que o backend recusava, e SUPER_ADMIN vê o menu e as
  ferramentas de gestor. Backend segue sendo a única fonte de regra.
- Cliente: `/acompanhar#<token>` (token no fragmento, fora de log), layout A
  claro, só status/horário/técnico — sem notas, foto ou assinatura.

## Fora desta fatia (honesto)

- Fila offline de arquivos (IndexedDB) e compressão de foto no aparelho.
- PWA instalável em `app.inovatitech.com.br`, rota no mapa e lembretes no
  Telegram: próximas fatias, decisões já registradas na spec.

## Prova

- `frontend/lib/field-app.test.ts`: layout por papel, rótulos, próximas
  ações, ordem de rota, prontidão p/ concluir, fila offline sem duplicar.
- Typecheck, suíte frontend e build de produção verdes.
