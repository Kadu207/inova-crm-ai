# Spec 048 — SUPPORT (técnico): app do técnico, agenda/OS/tarefas restritas

Decisão de Carlos (2026-12-24): o usuário Nicolas (técnico) não terá acesso
total nem administrador. Acesso dele: app do técnico, visualizar a agenda,
visualizar e concluir ordens de serviço e visualizar tarefas. Restante
negado. Ele relatou que, pelo slatec, o Nicolas via leads, funil e várias
outras informações.

## Causa (evidência no código)

1. Frontend: itens de navegação sem `roles` valem para todos os papéis
   (`frontend/lib/navigation.ts`), então SUPPORT via o menu quase inteiro.
2. Backend: rota sem `@Roles` era liberada para qualquer autenticado
   (`RolesGuard` retornava `true` sem papéis exigidos) — leads, funil,
   empresas, contatos, dashboard etc. respondiam para SUPPORT direto na API.
3. Várias rotas listavam SUPPORT explicitamente fora do campo: conversas,
   tarefas, contatos, agentes de IA, SLA, OS e escrita/exportação da agenda.

## Regra nova (backend é a única fonte)

Papel SUPPORT = técnico de campo. Permitido, e só isso:

- Autenticação própria: `GET /auth/me`, logout, trocar a própria senha.
- Agenda em leitura: `GET /calendar/events`, `GET /calendar/technicians`.
  Sem criar/editar/confirmar/recusar/excluir, sem exportar CSV, sem
  conectar/sincronizar calendário externo, sem configurar disponibilidade.
- App do técnico (`/calendar/field/*` e execução de campo do próprio
  atendimento): agenda de campo, rota, lembretes (leitura da própria
  config/entregas), transição, checklist, foto e assinatura — regra fina
  existente (técnico só o próprio atendimento) permanece.
- Ordens de serviço: visualizar lista/detalhe/PDF/fotos e concluir a OS
  dele (execução, apontamentos e fotos), só a OS atribuída a ele — regra
  fina existente no service. Sem criar/editar valores, sem enviar aceite,
  sem lista de técnicos.
- Tarefas: somente visualizar, e só as atribuídas a ele (lista filtrada
  no backend; detalhe de tarefa de outro responde 404). Sem criar, editar
  ou excluir.

Todo o resto responde 403 para SUPPORT direto na API: dashboard, empresas,
contatos, leads, funil/pipelines, oportunidades, tarefas, produtos,
serviços, propostas, contratos, financeiro, cobrança,
atendimento/conversas, agentes de IA, SLA, relatórios, configurações,
usuários, permissões, auditoria, import/export e Admin SaaS.

## Fail-closed

- Rota autenticada sem `@Roles` e sem `@Public`/`@PlatformApi` passa a ser
  negada para todos (antes liberava qualquer autenticado). Toda rota atual
  ganha `@Roles` explícito; rota nova esquecida nasce fechada.
- `@PlatformApi` continua restrito ao API_TOKEN no JwtAuthGuard.
- SUPER_ADMIN continua furando listas de `@Roles` (plataforma), mas não
  rota sem `@Roles`.

## Frontend (só apresentação)

- Menu do SUPPORT: só Agenda, App do técnico, Ordens de serviço e Tarefas.
- Deep-link para outra tela redireciona para o app do técnico; login do
  SUPPORT cai no app do técnico (na raiz, se for o host slatec).
- Matriz exibida em Permissões (vem do backend) reflete a regra nova.

## Fora de escopo

- Não muda o papel gravado de nenhum usuário: Nicolas precisa estar como
  SUPPORT em CRM → Usuários (se estiver ADMIN, continua administrador —
  isso é dado, não código).
- Sem migration/tabela nova; RLS existente intocada.
- VIEWER e demais papéis mantêm o acesso de leitura que já tinham.

## Critério de pronto / prova

- TDD: testes de acesso negado direto no guard/API e de navegação falhando
  antes, verdes depois.
- Suíte backend completa, typecheck e build de produção do backend;
  testes frontend, typecheck e build de produção do frontend.
- PR draft, sem merge e sem deploy (aprovação de Carlos).
