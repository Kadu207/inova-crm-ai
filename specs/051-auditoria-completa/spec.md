# Spec 051 — Auditoria completa das operações (CRM + slatec)

Pedido: menu Auditoria completo, cobrindo as operações do CRM e do slatec
(app do técnico), visível só para ADMIN/MANAGER, regra no backend, com testes.

## Estado anterior (evidência no código, main `ff7c66a`)

1. O item de menu "Auditoria" já existia (`frontend/lib/navigation.ts`,
   papéis SUPER_ADMIN/ADMIN/MANAGER), mas a página usava o recurso genérico
   `audit-logs`, que não existe na API (o controller é `GET /audit`) — a tela
   não mostrava a trilha real.
2. `GET /audit` já era `@Roles(ADMIN, MANAGER)`, porém devolvia só os últimos
   100 registros, sem filtro, paginação, ator ou origem.
3. A gravação era esparsa: login, webhooks, transição de campo, agentes de IA,
   lembretes e sequência de documentos. Criar/editar/excluir lead, empresa,
   proposta, OS, usuário, financeiro etc. não gerava registro de auditoria.

## Regra nova

### Captura (backend, automática)

- Interceptor global de operações (`OperationAuditInterceptor`, registrado no
  `AuditModule`): toda requisição autenticada de escrita
  (POST/PUT/PATCH/DELETE) com usuário e tenant gera um `AuditLog` com
  ator (`userId`), tenant, ação (CREATE/UPDATE/DELETE; EXPORT em rotas de
  exportação), entidade (primeiro segmento da rota), id da entidade (parâmetro
  da rota ou `id` da resposta), IP e metadata
  `{ kind: 'operation', source, method, path, status, outcome, role }`.
- `source = 'slatec'` quando a origem (Origin/Referer) é
  `slatec.inovatitech.com.br` ou a rota é de execução de campo
  (`/calendar/events/:id/field/*`); senão `source = 'crm'`. Assim a operação
  do técnico no slatec e a operação no CRM aparecem na mesma trilha,
  separáveis por filtro.
- Sucesso e erro são registrados (`outcome`), sem alterar a resposta: falha ao
  gravar auditoria nunca derruba a operação (log de aviso no servidor).
- Nunca grava corpo da requisição, query string, senha, token ou segredo.
  `AuditService.log` também remove chaves sensíveis da metadata
  (password/token/secret/authorization etc.) de qualquer chamador.
- Fora da captura automática: leituras (GET), login (já auditado no
  `AuthService` com resultado), refresh de sessão (rotação de token, ruído),
  rotas públicas/sem tenant e webhooks (já auditados como WEBHOOK).
- Registros de domínio existentes (login, campo, IA, webhook) permanecem;
  os de operação levam `metadata.kind = 'operation'`.
- Escrita dentro do contexto do tenant (`runWithTenant`), respeitando a RLS
  já existente em `audit_logs`. Sem migration nova.

### Consulta (backend é a única fonte da regra)

- `GET /audit` e `GET /audit/summary`: `@Roles(ADMIN, MANAGER)` na classe.
  SALES, SUPPORT (técnico/slatec) e VIEWER recebem 403 direto na API.
  SUPER_ADMIN segue o bypass de plataforma já existente no `RolesGuard`.
- `GET /audit` aceita `page`, `pageSize` (1–100), `action`, `entityType`,
  `userId`, `source` (`crm`|`slatec`), `search` (entidade, id, nome/e-mail do
  ator), `from`, `to`; sempre restrito ao tenant do token. Retorna
  `{ data, meta: { page, pageSize, total } }` com o ator
  (`id`, `name`, `email`, `role`) incluído. Filtro inválido → 400.
- `GET /audit/summary`: total, últimas 24h, por origem (CRM/slatec) e por
  ação, só do tenant.
- Registros antigos sem `metadata.source` aparecem em "Todas as origens" e
  não contam nos recortes CRM/slatec do resumo.

### Tela (só apresentação)

- `/auditoria` passa a consumir `GET /audit` de verdade: cartões de resumo,
  filtros de origem (Todas/CRM/Slatec), ação, período e busca, paginação,
  ator, entidade, origem, resultado, IP e detalhe da metadata.
- Menu inalterado nesta spec (já restrito a ADMIN/MANAGER no frontend; o
  backend decide). Nenhum arquivo da spec 049 é tocado.

## Critério de pronto

- Testes backend: 403 para SALES/SUPPORT/VIEWER e acesso para ADMIN/MANAGER
  nas duas rotas; filtros/paginação/tenant na consulta; interceptor grava
  escrita do CRM e do slatec (origem e rota de campo), ignora GET/refresh/
  sem usuário, registra erro sem engolir a exceção, não grava segredo e
  falha de gravação não quebra a operação.
- Testes frontend: rótulos/origem e montagem da query de filtros.
- Build backend e frontend, typecheck e suítes existentes verdes.
