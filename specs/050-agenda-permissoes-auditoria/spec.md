# Spec 050 — Agenda/permissões/OS/foto: fechamento da auditoria 2026-12-25 (item 1 expandido)

Base: `main` `ff7c66a987b6` (PR #46). Origem: auditoria completa de
2026-12-25, item 1 do plano + itens relacionados (agenda, permissões, OS,
foto, VIEWER, frontend fail-open). PR pequeno, **sem merge e sem deploy**
(aprovação de Carlos). Regra só no backend; frontend só apresentação.

## Problemas (evidência na auditoria)

1. `GET /calendar/events`: SUPPORT/VIEWER sem filtro por técnico, sem teto
   de período, com telefone/endereço/notes de todos — contorna o bloqueio
   de exportação CSV desses papéis.
2. `GET /calendar/technicians`: SUPPORT lista todos os usuários do tenant.
3. OS `addEntry`: SUPPORT lança apontamento em nome de outro técnico
   (`dto.technicianId` arbitrário).
4. VIEWER lê foto e PDF de qualquer OS; o payload da OS entrega
   `photoUrls` ao VIEWER.
5. Detalhe de campo (`GET /calendar/events/:id/field`): VIEWER recebe o
   evento cru (endereço/notes) de qualquer atendimento, embora foto e
   assinatura já sejam negadas a ele. Agenda de campo sem teto de janela.
6. Varredura de acesso do SUPPORT cobre 33/37 controllers (fora: health,
   lgpd, webhooks, platform/idempotency — e os controllers públicos de
   propostas/OS) e a allowlist não inclui upload/download de foto e
   assinatura do campo (`uploadPhoto`/`photo`/`uploadSignature`/
   `signature`), então o teste não prova que o técnico continua operando.
7. Frontend fail-open: `canAccessPath` libera qualquer papel em rota sem
   item de nav; item de nav sem `roles` vale para todos. Menu diverge do
   backend no SLA (SALES tem leitura na API, não via o item).

## Regra nova (backend decide)

### Agenda (`GET /calendar/events`)

- SUPPORT: eventos **só os atribuídos a ele** (`assignedToId = actor.sub`,
  mesmo pedindo outro na query — mesmo padrão de tarefas/OS). Tarefas já
  eram só as dele. Detalhe completo do próprio atendimento permanece.
- VIEWER: vê a grade (horário, título, status, tipo, prioridade, técnico),
  mas evento **de outro** vem sem PII: `address`/`notes` nulos e
  `lead`/`conversation` nulos (sem nome/telefone de cliente). Evento
  atribuído ao próprio VIEWER mantém o detalhe.
- Janela: SUPPORT e VIEWER no máximo **31 dias** por consulta; acima,
  `400` (a tela usa 7 dias). ADMIN/MANAGER/SALES/SUPER_ADMIN inalterados.
- `GET /calendar/technicians`: SUPPORT recebe **só o próprio registro**;
  demais papéis inalterados.

### Campo (app do técnico)

- `GET /calendar/field/appointments`: SUPPORT com teto de 31 dias (a tela
  usa 7). Escopo "só os próprios" já existia.
- `GET /calendar/events/:id/field`: VIEWER continua sem foto/assinatura e
  passa a receber o evento sem `address`/`notes` quando o atendimento não
  é dele.

### Ordens de serviço

- `addEntry`: SUPPORT sempre grava `technicianId = actor.sub`, ignorando
  `dto.technicianId`. ADMIN/MANAGER podem registrar apontamento em nome
  do técnico (validação de tenant existente permanece).
- VIEWER: `GET /service-orders/:id/pdf` e `GET /service-orders/:id/photos/:filename`
  respondem **403** direto na API (método com `@Roles` sem VIEWER); o
  payload da OS para VIEWER vem com `photoUrls: []`. Leitura da OS
  (lista/detalhe sem custo/margem) permanece. SUPPORT continua só na OS
  dele, com foto/PDF da própria OS.

### Varredura automática de controllers

- O teste de acesso negado do SUPPORT importa **todos** os controllers
  (incl. health, lgpd, webhooks, platform/idempotency, públicos de
  propostas/OS) e descobre os arquivos `*.controller.ts` em `backend/src`
  automaticamente: controller novo fora da varredura quebra o teste.
- Allowlist do SUPPORT inclui foto/assinatura do campo
  (`uploadPhoto`, `photo`, `uploadSignature`, `signature`) e foto/PDF da
  OS dele (`uploadPhoto`, `photo`, `pdf`).
- Handlers `@Public`/`@PlatformApi` são listados explicitamente no teste
  (não somem em silêncio): plataforma exige `API_TOKEN` no JwtAuthGuard,
  JWT de SUPPORT não entra.

### Frontend (só apresentação, fail-closed)

- `canAccessPath`: rota sem item de nav conhecido é **negada** para todos
  (antes liberava qualquer autenticado). Raiz do slatec inalterada.
- Item de nav sem `roles`: negado para todos (antes valia para todos);
  todo item atual declara `roles`.
- Menu do SLA alinhado ao backend: SALES passa a ver o item (a API já
  permitia leitura de SLA para SALES). Nenhuma outra mudança de menu.
- Tela da OS: VIEWER não vê botão de PDF nem fotos (backend já nega).

### Matriz exibida (backend)

- `ROLE_PERMISSIONS` reflete: SUPPORT agenda só os próprios atendimentos;
  VIEWER agenda sem dados de cliente de outro e OS sem foto/PDF.

## Fora de escopo

- Itens 2–5 da auditoria (webhooks/SSRF, infra, supply chain, conferência
  de RLS em produção) — PRs próprios.
- Token de acompanhamento do cliente na URL, FK composta, purge LGPD.
- VIEWER continua lendo CRM core (leads/contatos) como hoje; esta spec
  fecha agenda/OS/foto, não redesenha o papel.
- Sem migration/tabela nova; RLS existente intocada.

## Critério de pronto / prova

- TDD: testes novos falhando antes (agenda escopo/janela/PII, technicians,
  addEntry forçado, VIEWER foto/PDF 403 + payload, varredura completa,
  frontend fail-closed), verdes depois.
- Suíte backend completa, typecheck e build de produção do backend;
  testes frontend, typecheck e build de produção do frontend.
- PR draft, sem merge e sem deploy.
