# Tarefas — 038-app-tecnico

**Status:** aguardando aprovação da [`spec.md`](spec.md) e das decisões do §13 por Carlos.

## Agora (este PR)

- [x] Inspecionar o repositório e confirmar agenda, papéis e notificador do Telegram existentes.
- [x] Escrever a especificação completa (`spec.md`), plano (`plan.md`) e tarefas (este arquivo).
- [x] Protótipo navegável isolado com dados fictícios (`prototype/index.html`): técnico, gestor e cliente.
- [x] Validar localmente spec e protótipo e registrar a evidência no PR.
- [ ] Carlos aprova a spec e responde (ou adia) as decisões do §13 — uma aprovação agrupada.
- [ ] Merge deste PR somente após aprovação explícita. Sem deploy nesta etapa.

## Etapa 1 — Backend de campo

- [ ] Testes de acesso negado da matriz do §11 da spec, falhando primeiro.
- [ ] Migration das tabelas novas com RLS, política por tenant e grants mínimos na mesma migration.
- [ ] Endpoints de execução (marcos, checklist, foto, assinatura, sincronização idempotente), regra só no backend.
- [ ] Suíte, typecheck e build de produção verdes no commit proposto.

## Etapa 2 — PWA do técnico (online)

- [ ] Casca PWA instalável com identidade grafite/laranja, login do CRM.
- [ ] Dia, semana, rota e detalhe do atendimento; transições de status validadas pelo backend.

## Etapa 3 — Checklist, fotos e assinatura

- [ ] Modelos de checklist por serviço, fotos antes/durante/depois, assinatura na tela.
- [ ] Conclusão gravando no CRM e aparecendo no histórico do cliente.

## Etapa 4 — Offline e sincronização

- [ ] Cache de leitura, fila de escrita idempotente, conflito com prevalência do servidor.
- [ ] Teste de concluir offline e sincronizar sem duplicar nem perder foto/assinatura.

## Etapa 5 — Gestor e cliente

- [ ] Painel da equipe, fila de solicitações, atribuição/reatribuição com validação de conflito.
- [ ] Link seguro do cliente com expiração, revogação e teste de acesso negado.

## Etapa 6 — Notificações

- [ ] Eventos do §9 da spec no bot do Telegram existente, sem segredo novo no chat.

## Etapa 7 — Publicação

- [ ] `app.inovatitech.com.br` com TLS, conferência em produção e plano de volta atrás.
- [ ] Deploy somente com aprovação explícita e bloco validado.
