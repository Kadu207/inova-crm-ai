# Tarefas — 038-app-tecnico

**Status:** layout híbrido aprovado por Carlos em 2026-12-24 (spec §6.5); etapa 1 implementada em PR draft empilhado sobre o PR da spec, sem merge e sem deploy. Decisões do §13 seguem pendentes (ver PR da etapa 1).

## Agora (este PR)

- [x] Inspecionar o repositório e confirmar agenda, papéis e notificador do Telegram existentes.
- [x] Escrever a especificação completa (`spec.md`), plano (`plan.md`) e tarefas (este arquivo).
- [x] Protótipo navegável isolado com dados fictícios (`prototype/index.html`): técnico, gestor e cliente.
- [x] Validar localmente spec e protótipo e registrar a evidência no PR.
- [x] Carlos aprovou o layout híbrido em 2026-12-24 (A técnico/cliente, B gestor).
- [ ] Carlos responde (ou adia) as decisões do §13 — uma aprovação agrupada.
- [ ] Merge deste PR somente após aprovação explícita. Sem deploy nesta etapa.

## Etapa 1 — Backend de campo (PR draft empilhado, sem merge/deploy)

- [x] Testes de acesso negado da matriz do §11 da spec, falhando primeiro (TDD).
- [x] Migration aditiva das tabelas novas (`field_executions`, `field_checklist_items`, `field_photos`, `field_sync_operations`, `field_client_links`) com RLS forçada, política `tenant_isolation` e grants mínimos ao `crm_app` na mesma migration; status `NOT_DONE` adicionado ao enum existente.
- [x] Endpoints de execução (agenda de campo, marcos/transições, checklist, foto, assinatura, link seguro do cliente, sincronização idempotente), regra só no backend: papel vindo do banco, técnico só o próprio atendimento, gestor não executa em campo, SALES/VIEWER sem escrita e VIEWER sem foto/assinatura.
- [x] Suíte backend, typecheck, build, lint/format e RLS em Postgres real validados no commit proposto (evidência no PR).
- [ ] Merge/deploy somente com aprovação explícita de Carlos.

## Etapa 2 — PWA do técnico (online)

- [ ] Casca PWA instalável com identidade grafite/laranja, login do CRM.
- [ ] Dia, semana, rota e detalhe do atendimento; transições de status validadas pelo backend.

## Etapa 3 — Checklist, fotos e assinatura

- [ ] Modelos de checklist por serviço.
- [x] Fotos antes/durante/depois com upload validado por bytes, download
      autorizado e assinatura desenhada no canvas (`foto-assinatura.md`),
      sem migration nova (tabelas/RLS da etapa 1) e sem merge/deploy nesta fatia.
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
