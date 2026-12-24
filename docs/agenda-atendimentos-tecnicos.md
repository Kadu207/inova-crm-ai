# Documentação completa — Agendamentos técnicos da Inova TI

**Projeto:** controle de agendamentos de atendimentos técnicos no CRM da Inova TI
**Repositório:** `Kadu207/inova-crm-ai` (CRM) e `Kadu207/inova-agenda-ai` (app de agenda)
**Produção:** https://crm.inovatitech.com.br/ (tenant `inova`)
**Atualizado em:** 21/12/2026
**Estado geral:** fases 1 e 2 em produção — agenda interna completa e página pública de horários livres em https://crm.inovatitech.com.br/agendar, com solicitação virando lead, confirmação/recusa/expiração e privacidade essencial; este PR de fechamento da fase 2 atualiza esta documentação e corrige a atualização imediata do card na /agenda

Documentos de origem: `desenho-agendamentos-tecnicos.md` (desenho aprovado por Carlos em 19/12/2026) e `auditoria-agenda-crm-fase1.md` (auditoria da agenda nativa). Esta documentação consolida os dois com o que já foi implementado e conferido no código.

## Como ler este documento

Cada item está marcado com um dos três estados:

- **Em produção** — mergeado na `main` e deployado na VPS.
- **Em PR** — código aberto para revisão, ainda não mergeado nem deployado.
- **Plano** — desenhado e aprovado em conceito, sem código ainda.

## Sumário

1. Visão e objetivo
2. Arquitetura e fases
3. Modelo de dados
4. Regras de negócio
5. API
6. Tela /agenda
7. Operação e deploy
8. Testes e validação
9. Histórico de PRs
10. Decisões de Carlos (fase 2) e pendências
11. Riscos
12. Próximos passos

## 1. Visão e objetivo

A Inova TI faz atendimentos técnicos (TI e informática, redes Wi-Fi e cabeada, rede estruturada, consultoria e manutenção, telefonia, servidores, firewall, cybersecurity, segurança eletrônica, telemetria, desenvolvimento de softwares e sistemas, landing pages, hospedagem de sites, controle de acesso, venda e instalação de equipamentos como Starlink). Esses atendimentos precisam de um controle de agendamento confiável.

Requisito definido por Carlos em 19/12/2026:

- O **cliente** vê apenas os **horários disponíveis**, sem nenhum dado de quem já agendou.
- **Carlos e a equipe** veem a **agenda completa**: cliente, endereço, técnico, status e histórico.

Pergunta original de Carlos: dá para usar a agenda nativa do CRM, planilha e o app de agenda existente? Resposta do desenho aprovado: **sim para CRM + app, com uma fonte de verdade só; planilha, só como exportação.**

Critério de pronto da fase 1: Carlos agenda, remarca, cancela e conclui atendimentos só pelo CRM, vê a agenda completa por técnico e nenhum horário do mesmo técnico fica duplicado sem aviso.

## 2. Arquitetura e fases

### 2.1 Fonte de verdade única: agenda nativa do CRM — em produção

Tudo que é atendimento técnico vive na agenda nativa do CRM (`/agenda`, Spec 036), ligado a cliente, lead e conversa. O atendimento nasce ligado ao canal de onde o cliente veio (site, WhatsApp, Telegram e, quando a integração fechar, Instagram), porque os canais já caem no CRM via Chatwoot e n8n.

Não foi criada tabela paralela de agendamentos: o modelo `CalendarEvent` existente foi estendido. Isso evita duplicar agenda, sincronização Google/Outlook (Spec 037) e tela.

### 2.2 Fase 1 — agenda interna completa — em produção

Objetivo: Carlos e a equipe agendam tudo pelo CRM, com campos e regras de atendimento técnico.

| PR da fase 1             | Escopo                                                           | Estado                              |
| ------------------------ | ---------------------------------------------------------------- | ----------------------------------- |
| PR 1 — modelo/migration  | Campos, enums, relações e índices                                | Em produção (PR #5)                 |
| PR 2 — API               | DTOs, validações, conflito, filtros, cancelamento                | Em produção (PR #6)                 |
| PR 3 — tela /agenda      | Formulário, detalhe, status, filtros                             | Em produção (PR #7)                 |
| PR 4 — follow-up e lead  | Criar atendimento a partir de /atendimento e do lead             | Em produção (PR #10)                |
| PR 5 — fechamento        | Exportação CSV e documentação no repositório                     | Em produção (PR #11)                |
| Infra — deploy/migration | Deploy roda migration como dono e re-concede acesso ao `crm_app` | Mergeado (PRs #8 e #9); ver seção 7 |

### 2.3 Fase 2 — página pública de disponibilidade — em produção

Página pública em https://crm.inovatitech.com.br/agendar (grafite + laranja, paleta do site) que lê a agenda do CRM e mostra **somente horários livres** da empresa, sem escolher técnico e sem nome de cliente, endereço ou qualquer detalhe de quem já agendou. Política em https://crm.inovatitech.com.br/privacidade.

Decisões de Carlos (20/12/2026): 2 técnicos (ele e mais um colaborador); duração padrão de 60 min com folga/deslocamento de 20 min editável; reserva direta e solicitação no sistema, padrão **solicitação confirmada por ele**; segunda a sexta das 8h às 18h30 e sábado das 8h30 às 12h30, antecedência mínima de 4h; base em Conselheiro Lafaiete - MG, com atendimento em Minas Gerais, São Paulo, Rio de Janeiro, Brasília, Mato Grosso, algumas cidades do Nordeste, Espírito Santo, Florianópolis e Curitiba. Por isso a solicitação pede cidade/UF.

| PR da fase 2 | Escopo | Estado |
| --- | --- | --- |
| PR 1 — configuração | Janela, duração, folga, antecedência, horizonte (14 dias), retenção (24h), modo de reserva e técnicos participantes em `TenantConfig` (`agendaAvailability`), com tela na /agenda | Em produção (PR #12, SHA `2198c1c42da4`) |
| PR 2 — endpoint público | `GET /calendar/public/availability?tenant=inova`, só horários livres, grade de 30 min em America/Sao_Paulo, rate limit e cache curto | Em produção (PR #13 + correção de tenant/RLS PR #14, SHA `fef30395be7e`) |
| PR 3 — solicitação | `POST /calendar/public/booking-requests?tenant=inova`: revalida o horário, cria/reaproveita contato pelo WhatsApp, gera lead + evento `REQUESTED` segurando o horário; deduplica pelo WhatsApp; no modo direto nasce confirmado | Em produção (PR #15, SHA `826a24c3538f`) |
| PR 4 — confirmação/expiração | Confirmar escolhendo técnico e deslocamento, recusar preservando o lead, expiração automática da retenção (cron a cada 15 min), coluna `retention_expires_at` | Em produção (PR #16, SHA `90e0a7048f7f`) |
| PR 5 — página pública | `/agendar` + `/privacidade`, finalidade no formulário, aceite obrigatório registrado, honeypot anti-spam | Em produção (PR #17, SHA `e57e2471420f`) |
| PR 6 — fechamento | Esta documentação, roteiro de uso e card da /agenda atualizando sem recarregar | Em PR (este) |

Regras que valem em produção:

- Capacidade é exatamente a lista de técnicos participantes salva na configuração: sem nenhum técnico participante marcado, nenhum horário é oferecido e nenhuma solicitação pública é aceita (fail-closed; não há fallback para todos os usuários do tenant). Antes de publicar/deployar essa regra, marcar os técnicos participantes e salvar.
- Horário livre se pelo menos um técnico participante estiver livre; ocupante sem técnico (solicitação pendente, bloqueio da empresa) consome uma unidade de capacidade. A ocupação reusa a janela da fase 1: `[startsAt − travelMinutes, endsAt]`.
- Evento sincronizado do Google/Outlook só bloqueia se estiver atribuído a um técnico participante; sem técnico não bloqueia, para agenda pessoal não fechar a grade silenciosamente. Para bloquear: atribuir o técnico ou criar um bloqueio (`BLOCK`) no CRM.
- Solicitação pendente segura o horário pela retenção configurada (24h padrão, nunca além do próprio horário). Confirmar depois da retenção vencida expira na hora (409); a grade pública ignora retenção vencida mesmo antes do cron.
- Rotas públicas (`@Public`) pulam o guard de tenant e o interceptor de RLS: o fluxo resolve o tenant pelo slug e lê/escreve dentro de `prisma.withTenant(tenant.id, ...)`. Sem isso, delegates tenant-scoped lançam erro (foi o 500 corrigido no PR #14).
- Privacidade essencial: finalidade explícita no formulário, link da política e aceite obrigatório registrado no lead (versão da política e data/hora). O restante de LGPD/cookies fica para depois da fase 2, por decisão de Carlos.

#### Roteiro de uso da página pública

1. **Divulgar o link** https://crm.inovatitech.com.br/agendar no site, na bio do @tiinova e nas conversas de WhatsApp quando o cliente pedir horário.
2. **Cliente escolhe** um dia e horário livre e preenche nome, WhatsApp, cidade/UF, tipo de serviço e descrição, aceitando a política de privacidade. Ele vê a mensagem de que a confirmação vem pelo WhatsApp informado.
3. **Solicitação cai no CRM**: lead novo (origem web) e evento **Solicitado** na /agenda, com o horário segurado até o fim da retenção. Nada é confirmado automaticamente no modo padrão.
   - **Aviso no Telegram**: solicitação **nova** (não duplicada) dispara mensagem do bot @InovaCRMAtendimentoBot para o celular do Carlos com nome, WhatsApp, cidade/UF, serviço, horário pedido e link da /agenda. Falha do Telegram nunca derruba a solicitação. Configuração (no `infrastructure/.env` da VPS, nunca no chat/repo): `TELEGRAM_BOT_TOKEN` = mesmo token já usado pela inbox Telegram do Chatwoot (`channel_telegram.bot_token`) e `TELEGRAM_BOOKING_NOTIFY_CHAT_ID` = id numérico do Carlos no Telegram (o mesmo gravado em `contacts.telegram_external_id`). Sem essas variáveis, o aviso fica desligado (log de aviso) e o agendamento funciona igual.
4. **Confirmar ou recusar** no detalhe do evento na /agenda: escolher o técnico, ajustar o deslocamento se a cidade for longe e clicar em **Confirmar solicitação**; ou **Recusar solicitação**, que libera o horário e preserva o lead. Depois, avisar o cliente pelo WhatsApp (manual, por enquanto).
5. **Sem confirmação em 24h**, a solicitação expira sozinha, o horário volta a ficar livre e o lead continua no CRM para contato posterior.
6. **Bloquear um período** (folga, feriado, obra longa): criar um evento de bloqueio na /agenda ou atribuir o compromisso ao técnico; o horário some da página pública. Atenção: feriados **não** são bloqueados automaticamente — 25/12 e 01/01 aparecem como dias normais se ninguém bloquear.
7. **Ajustar regras** na seção “Disponibilidade pública” da /agenda: janela por dia, duração, folga, antecedência, horizonte, retenção, modo de reserva e técnicos participantes.

### 2.4 Fase 3 — app do técnico — plano

O `inova-agenda-ai` é hoje um PWA separado de planejamento pessoal (dia/semana/mês, recorrências, lembretes, Web Push), com base de dados própria. Ele **não** deve virar uma segunda agenda com dados próprios, senão CRM e app divergem.

Reaproveitamento desenhado:

- O app passa a **ler os atendimentos do CRM** via API e vira a tela do técnico no celular: agenda do dia, endereço com link para Maps/Waze, lembretes e Web Push, coisas que ele já sabe fazer.
- Mudança de status pelo celular (em deslocamento, em atendimento, concluído), com registro de horário.
- Recorrências do app podem servir para manutenções periódicas, gerando eventos no CRM.

### 2.5 Planilha — só relatório — em produção

Exportação ocasional em CSV para conferir atendimentos do mês ou mandar para a contabilidade (PR #11, em produção). Nunca como lugar onde se agenda: planilha desatualiza, não bloqueia horário duplicado e expõe dado de cliente com facilidade.

### 2.6 Componentes envolvidos

| Componente                                             | Papel no projeto                                                    | Estado                              |
| ------------------------------------------------------ | ------------------------------------------------------------------- | ----------------------------------- |
| CRM `inova-crm-ai` (Next.js, NestJS/Prisma/PostgreSQL) | Fonte única da agenda                                               | Em produção                         |
| Chatwoot + n8n                                         | Entrada dos canais (site, WhatsApp, Telegram) virando lead/conversa | Em produção                         |
| Site inovatitech.com.br                                | Captação pelo widget de chat; link da página pública a divulgar      | Em produção                         |
| App `inova-agenda-ai`                                  | Futura visão do técnico lendo o CRM                                 | Plano (fase 3)                      |
| Google/Outlook (Spec 037)                              | Eventos externos espelhados na agenda                               | Em produção                         |

## 3. Modelo de dados

Tudo nesta seção está **em produção**: o código entrou no deploy do SHA `034979f6c857` (19/12/2026) e a migration foi aplicada na VPS na noite de 19/12/2026 (ver seções 3.3 e 7).

### 3.1 CalendarEvent (tabela `calendar_events`)

Modelo existente estendido de forma aditiva. Campos originais:

| Campo                 | Tipo          | Descrição                                         |
| --------------------- | ------------- | ------------------------------------------------- |
| `id`                  | String (cuid) | Identificador                                     |
| `tenantId`            | String        | Tenant dono do evento (isolamento)                |
| `title`               | String        | Título do atendimento/compromisso                 |
| `startsAt` / `endsAt` | DateTime      | Início e fim; a duração é a diferença             |
| `allDay`              | Boolean       | Dia todo                                          |
| `type`                | String livre  | Legado: `meeting`, `follow_up`, `task`            |
| `notes`               | String?       | Observações internas, nunca visíveis ao cliente   |
| `assignedToId`        | String?       | Técnico responsável (User)                        |
| `conversationId`      | String?       | Conversa de origem                                |
| `leadId`              | String?       | Lead vinculado                                    |
| `taskId`              | String?       | Tarefa vinculada                                  |
| `provider`            | String        | `crm`, `google` ou `outlook`                      |
| `externalId`          | String?       | ID no provedor externo; único por tenant+provider |

Campos novos da fase 1 (PR #5):

| Campo           | Tipo                        | Default     | Descrição                                                    |
| --------------- | --------------------------- | ----------- | ------------------------------------------------------------ |
| `status`        | Enum `CalendarEventStatus`  | `CONFIRMED` | Status do atendimento                                        |
| `serviceType`   | Enum `CalendarServiceType`? | null        | Tipo de serviço controlado                                   |
| `priority`      | Enum `TaskPriority`         | `MEDIUM`    | Prioridade, reusando o enum de tarefas                       |
| `address`       | String?                     | null        | Endereço do atendimento (não existia nem em Contact/Company) |
| `travelMinutes` | Int                         | 0           | Tempo de deslocamento antes do atendimento, em minutos       |
| `createdById`   | String?                     | null        | Quem criou (auditoria)                                       |
| `updatedById`   | String?                     | null        | Quem editou por último (auditoria)                           |
| `cancelledAt`   | DateTime?                   | null        | Quando foi cancelado                                         |

Relações Prisma formais criadas no PR #5, todas `onDelete: SetNull`: Lead, Task e User (responsável, criador e editor). Antes, `leadId`, `taskId` e `assignedToId` eram IDs soltos, sem chave estrangeira nem validação.

Índices novos: `(tenant_id, assigned_to_id, starts_at)` para agenda e conflito por técnico, e `(tenant_id, status)` para filtros e ocupação.

### 3.2 Enums

`CalendarEventStatus` — ciclo de vida do atendimento:

| Valor         | Rótulo          | Ocupa a agenda do técnico? |
| ------------- | --------------- | -------------------------- |
| `REQUESTED`   | Solicitado      | Sim                        |
| `CONFIRMED`   | Confirmado      | Sim                        |
| `EN_ROUTE`    | Em deslocamento | Sim                        |
| `IN_PROGRESS` | Em atendimento  | Sim                        |
| `COMPLETED`   | Concluído       | Não                        |
| `CANCELLED`   | Cancelado       | Não                        |

`CalendarServiceType` — tipo de serviço:

| Valor             | Rótulo                                    |
| ----------------- | ----------------------------------------- |
| `INSTALLATION`    | Instalação                                |
| `MAINTENANCE`     | Manutenção                                |
| `TECHNICAL_VISIT` | Visita técnica                            |
| `QUOTE`           | Orçamento                                 |
| `FOLLOW_UP`       | Follow-up                                 |
| `BLOCK`           | Bloqueio (folga, compromisso, obra longa) |
| `OTHER`           | Outro                                     |

`TaskPriority` — prioridade reaproveitada de tarefas: `LOW`, `MEDIUM`, `HIGH`, `URGENT`.

### 3.3 Migration

Arquivo: `backend/prisma/migrations/20261220010000_agenda_fase1_atendimento/migration.sql`.

- **Aditiva e retrocompatível:** colunas nullable ou com default seguro; eventos atuais e sincronizados (Google/Outlook) seguem válidos como `CONFIRMED`, sem backfill e sem tocar no sync.
- Antes de criar as chaves estrangeiras, a migration **anula referências órfãs** de `lead_id`, `task_id` e `assigned_to_id` (IDs soltos que não apontam para registro existente), senão a criação da constraint falharia no deploy. Os eventos são preservados.
- Aplicada em produção na noite de 19/12/2026. Atenção à lição registrada na seção 7: o deploy de imagens **não** aplicava migration, e a primeira tentativa manual rodou como `crm_app` e falhou por permissão; a aplicação correta foi como dono do banco, com `resolve --rolled-back` da tentativa falha e re-grant ao `crm_app`.

### 3.4 Modelos de apoio já existentes

- `Task`: status, prioridade, vencimento e responsável; tarefas com vencimento aparecem na agenda como itens somente leitura.
- `Lead`: contato, empresa, responsável, status e origem.
- `Contact`: nome, e-mail, telefone e identidades WhatsApp/Telegram.
- `Conversation`: liga contato, lead e Chatwoot.
- `User`: papéis `SUPER_ADMIN`, `ADMIN`, `MANAGER`, `SALES`, `SUPPORT`, `VIEWER`.
- `TenantConfig`: chave/valor JSON por tenant; candidata a guardar janela e regras da fase 2 sem tabela nova no começo — plano.
- `CalendarAccount`: OAuth Google/Outlook por usuário (Spec 037).

O que **não** existe no CRM: recorrência, lembretes/notificações próprios e timezone do tenant. Datas trafegam em ISO/UTC e a tela usa a hora local do navegador; para a fase 2 pública, fixar America/Sao_Paulo explicitamente.

## 4. Regras de negócio

Tudo nesta seção está **em produção** (PR #6), salvo indicação contrária. As regras vivem no backend (`backend/src/calendar/calendar.service.ts`), não só na tela: qualquer cliente da API obedece às mesmas travas.

### 4.1 Transições de status

| De              | Para                                                  |
| --------------- | ----------------------------------------------------- |
| Solicitado      | Confirmado, Cancelado                                 |
| Confirmado      | Em deslocamento, Em atendimento, Concluído, Cancelado |
| Em deslocamento | Em atendimento, Concluído, Cancelado                  |
| Em atendimento  | Concluído, Cancelado                                  |
| Concluído       | — (terminal)                                          |
| Cancelado       | Solicitado, Confirmado (reabrir; limpa `cancelledAt`) |

Transição fora da tabela retorna erro 400 com a transição tentada. Criar já como cancelado grava `cancelledAt` na hora.

### 4.2 Conflito de horário por técnico

Um técnico não pode ter dois atendimentos ocupantes cuja **janela ocupada** se sobreponha.

- Janela ocupada = de `startsAt - travelMinutes` até `endsAt`. O deslocamento é o tempo para **chegar** ao cliente, então o deslocamento do próximo atendimento não pode invadir o anterior.
- Status ocupantes: solicitado, confirmado, em deslocamento e em atendimento. Bloqueio (`BLOCK`) ocupa como qualquer atendimento, desde que tenha técnico e status ocupante.
- Cancelado e concluído **não** bloqueiam.
- Sem técnico atribuído, não há trava de conflito (compromisso solto continua permitido).
- Conflito retorna **409** nomeando o atendimento conflitante, com título e horário.
- A trava vale na criação e na edição (a edição ignora o próprio evento).
- Limite conhecido: a verificação é feita na aplicação, sem constraint de exclusão no banco; duas criações simultâneas do mesmo técnico no mesmo horário ainda podem correr em paralelo. Se aparecer na prática, o próximo passo é constraint no PostgreSQL.

Exemplo: atendimento A das 9h às 10h; atendimento B às 10h15 com 30 minutos de deslocamento ocupa desde 9h45, sobrepõe A e é recusado com 409. B às 10h30 com 30 minutos ocupa desde 10h, encaixa.

### 4.3 Cancelamento preserva histórico

Cancelar não apaga: o evento fica com status `CANCELLED` e `cancelledAt` preenchido, para operação e relatório. A operação é idempotente (cancelar de novo devolve o mesmo evento) e atendimento concluído não pode ser cancelado (erro 400). Não há mais hard delete de evento pela API.

### 4.4 Validações e isolamento por tenant

- `endsAt` precisa ser depois de `startsAt`; datas inválidas retornam 400.
- Técnico, lead, conversa e tarefa referenciados precisam **existir e pertencer ao mesmo tenant**; lead e tarefa excluídos (soft-delete) também são recusados. Antes do PR #6 dava para gravar ID de outro tenant ou inexistente.
- Toda leitura e escrita é escopada pelo `tenantId` vindo do token; evento de outro tenant responde 404, como se não existisse.
- Escrita restrita aos papéis `ADMIN`, `MANAGER`, `SALES` e `SUPPORT`. Leitura exige autenticação.
- Listagem valida o período (`to` depois de `from`) e o filtro de status.

### 4.5 Auditoria

`createdById` e `updatedById` são preenchidos a partir do usuário autenticado, somente se ele for usuário real do tenant (segurança da chave estrangeira). Criação antiga, sem os campos novos, continua funcionando com os defaults.

### 4.6 Listagem e janela

- A listagem usa **sobreposição** com a janela pedida: evento longo que começou antes da semana continua aparecendo. Antes filtrava só pelo início e o evento sumia.
- Sem `from`/`to`, usa a semana corrente.
- Filtros por técnico (`assignedToId`) e status; tarefas da janela também respeitam o filtro de técnico.
- Resposta enriquecida com nome do técnico e cliente/contato via lead ou conversa (nome e telefone), para a tela não precisar de chamadas extras.
- Tarefas com vencimento na janela entram como itens somente leitura, com id prefixado `task:`.
- Sem paginação nem limite: adequado para a visão semanal; revisar na fase 2.

### 4.7 Sincronização Google/Outlook

Eventos externos entram como `meeting`, deduplicados por tenant+provider+externalId, e seguem somente leitura. Eles nascem `CONFIRMED` pelo default, mas **sem técnico atribuído**, portanto hoje não participam da trava de conflito. Na fase 2, a disponibilidade pública precisa decidir como tratá-los, senão a fonte de verdade racha (risco registrado na seção 11).

## 5. API

Base: módulo `backend/src/calendar/`, controller `CalendarController`, autenticação Bearer (JWT) e tenant do token. Em produção, salvo a exportação CSV, que está no PR de fechamento da fase 1.

### 5.1 Endpoints

| Método e rota                     | Papéis                         | Descrição                                                         | Estado             |
| --------------------------------- | ------------------------------ | ----------------------------------------------------------------- | ------------------ |
| `GET /calendar/events`            | Autenticado                    | Lista eventos e tarefas da janela, com filtros                    | Em produção        |
| `POST /calendar/events`           | ADMIN, MANAGER, SALES, SUPPORT | Cria atendimento/compromisso                                      | Em produção        |
| `PATCH /calendar/events/:id`      | ADMIN, MANAGER, SALES, SUPPORT | Edita e muda status                                               | Em produção        |
| `DELETE /calendar/events/:id`     | ADMIN, MANAGER, SALES, SUPPORT | Cancela preservando histórico                                     | Em produção        |
| `GET /calendar/technicians`       | Autenticado                    | Lista técnicos do tenant (id, nome, papel) para o seletor da tela | Em produção        |
| `GET /calendar/events/export.csv` | Autenticado                    | Exporta atendimentos em CSV pt-BR com os filtros da listagem      | Em PR (fechamento) |
| `GET /calendar/connect/:provider` | Escrita                        | URL OAuth Google/Outlook (Spec 037)                               | Em produção        |
| `POST /calendar/oauth/exchange`   | Escrita                        | Troca o código OAuth por tokens                                   | Em produção        |
| `POST /calendar/sync`             | Escrita                        | Sincroniza eventos externos                                       | Em produção        |

O endpoint de técnicos nasceu no PR #7 porque `GET /users` é restrito a ADMIN/MANAGER e a tela não tinha como montar o seletor para os demais papéis; ele retorna só id, nome e papel dos usuários do tenant.

### 5.2.1 Exportação CSV — em PR

`GET /calendar/events/export.csv` aceita os mesmos parâmetros da listagem (`from`, `to`, `assignedToId`, `status`), sempre escopado pelo tenant do token, e devolve `text/csv; charset=utf-8` com `Content-Disposition: attachment`. Formato pensado para Excel em pt-BR: BOM UTF-8, delimitador `;`, datas `dd/mm/aaaa hh:mm` em America/Sao_Paulo, escape de aspas/delimitador/quebra de linha e neutralização de fórmula de planilha (célula começando com `=`, `+`, `-` ou `@` ganha apóstrofo). Colunas: Início, Fim, Título, Cliente (nome e telefone do contato do lead/conversa), Técnico, Status, Tipo de serviço, Prioridade, Endereço, Deslocamento (min) e Observações — rótulos em pt-BR. Tarefas não entram: exportação é de atendimentos. Período ou status inválidos retornam 400, como na listagem.

### 5.2 Listagem — parâmetros e resposta

Parâmetros de query, todos opcionais: `from` e `to` (ISO 8601), `assignedToId`, `status` (valor do enum).

Resposta: objeto com `from`, `to`, `events` (com técnico, lead e conversa enriquecidos) e `tasks` (itens somente leitura). Ordenação por início crescente.

### 5.3 Criação — DTO

Obrigatórios: `title` (até 300 caracteres), `startsAt` e `endsAt` (ISO 8601).

Opcionais: `allDay`, `type` (legado, até 50 caracteres), `status`, `serviceType`, `priority`, `address` (até 500), `travelMinutes` (inteiro de 0 a 1440), `notes` (até 5000), `assignedToId`, `conversationId`, `leadId`, `taskId`.

Defaults: status `CONFIRMED`, deslocamento 0, tipo legado `meeting`, prioridade `MEDIUM` pelo banco.

Exemplo de criação de atendimento:

```json
{
  "title": "Instalação de câmeras — Cliente Exemplo",
  "startsAt": "2026-12-22T13:00:00-03:00",
  "endsAt": "2026-12-22T15:00:00-03:00",
  "status": "CONFIRMED",
  "serviceType": "INSTALLATION",
  "priority": "HIGH",
  "address": "Rua Exemplo, 123 — Belo Horizonte/MG",
  "travelMinutes": 30,
  "assignedToId": "<id do técnico>",
  "leadId": "<id do lead>"
}
```

### 5.4 Edição — DTO

Todos os campos opcionais; só o que vier é alterado. Campos anuláveis podem ser **limpos com `null`**: `serviceType`, `address`, `notes`, `assignedToId`, `conversationId`, `leadId`, `taskId`. Mudança de status passa pela tabela de transições e pela trava de conflito com os valores resultantes.

### 5.5 Erros

| Código  | Quando                                                                                                                                                                                                                             |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400     | Datas inválidas ou fim antes do início; referência de outro tenant ou inexistente; transição de status inválida; cancelar concluído; período ou filtro inválidos; payload fora do DTO (enum, tamanho, deslocamento fora de 0–1440) |
| 401/403 | Sem autenticação ou papel sem permissão de escrita                                                                                                                                                                                 |
| 404     | Evento inexistente ou de outro tenant                                                                                                                                                                                              |
| 409     | Conflito de horário do técnico, nomeando o atendimento conflitante                                                                                                                                                                 |
| 503     | OAuth Google/Microsoft não configurado no servidor                                                                                                                                                                                 |

## 6. Tela /agenda

Rota `/agenda`, componente `frontend/components/AgendaClient.tsx`, **em produção** desde o deploy do PR #7 (SHA `c0dbc8073188`) e validada após a aplicação da migration:

- Visão semanal, segunda a domingo, com navegação anterior, hoje e próxima.
- Formulário completo de criação e edição: título, início, duração variável, técnico, status, tipo de serviço, prioridade, endereço, deslocamento e observações.
- Detalhe do atendimento ao clicar no card: cliente/contato, técnico, endereço, deslocamento, observações, editar e mudança de status respeitando as transições da API, incluindo cancelar preservando histórico e reabrir cancelado.
- Filtros por técnico e status, usando os parâmetros da API; cards da semana com cor por status, horário início–fim, técnico, cliente e tipo de serviço.
- Erro 409 tratado com mensagem orientando ajustar horário, deslocamento ou técnico.
- Eventos Google/Outlook e tarefas com vencimento seguem somente leitura; botões de conectar Google/Outlook e sincronizar.
- **Criação a partir da conversa e do lead (PR #10, em produção):** botão "Agendar atendimento" no detalhe da conversa em `/atendimento` e nas ações do detalhe do lead, levando para `/agenda` com cliente, título sugerido e vínculos (`conversationId`/`leadId`) pré-preenchidos via query params (`frontend/lib/agenda-link.ts`). Ao salvar, o atendimento nasce ligado à conversa e ao lead; a API valida existência e tenant dos IDs. Validado em produção sem criar atendimento de teste.
- **Exportar CSV (em PR):** botão na barra de filtros exporta a semana visível com os filtros atuais de técnico/status, baixando `agenda-<data-inicial>.csv` pelo endpoint da seção 5.2.1, com autenticação.

Limitações restantes: sem visão do dia além da semana; data/hora não vem pré-preenchida ao criar pela conversa/lead; sem recorrência nem lembretes próprios.

## 7. Operação e deploy

### 7.1 Fluxo oficial

1. Merge na `main` tocando `backend/**` ou `frontend/**` dispara o workflow **Build images (CI)**, que constrói as imagens Docker da API e do frontend e publica o artifact `inova-crm-images-<sha>`, com os tarballs, `images.env` e `SHA.txt`. Não há build na VPS.
2. No PC de Carlos, na pasta do repositório, o bloco PowerShell com travas: localiza o run do SHA, espera o build terminar em sucesso, baixa o artifact, confere o `SHA.txt` baixado contra o SHA esperado e só então envia por `scp` para a VPS e roda `infrastructure/scripts/load-ci-images-vps.sh`.
3. O script carrega as imagens, recria API e frontend sem build, espera a saúde e imprime `LOAD_CI_IMAGES_OK`, `api 200`, `fe 200` e o SHA. Qualquer falha antes para o bloco sem recarregar imagem antiga.
4. Migrations **não** rodam na subida da API (o container sobe com `node dist/main.js`). Desde os PRs #8 e #9, o `load-ci-images-vps.sh` da `main` chama `migrate-api-vps.sh` após o health check e antes do `LOAD_CI_IMAGES_OK`, e esse script roda `prisma migrate deploy` **como dono do banco** (URL montada de `POSTGRES_USER`/`POSTGRES_PASSWORD`/`POSTGRES_APP_DB` do `infrastructure/.env`, sem imprimir senha) e ao final re-concede acesso ao `crm_app` via `setup-crm-app-role.sh`. Migration que falhar derruba o deploy com erro visível. **Cuidado operacional:** o script executado é o do checkout `/opt/inova-crm-ai` na VPS, e o fluxo de deploy só envia imagens — atualizar esse checkout para a `main` atual (preservando o `infrastructure/.env`) é pré-requisito para o próximo deploy usar os scripts novos.
5. A API roda como `crm_app` (NOSUPERUSER/NOBYPASSRLS, para o RLS valer), que só tem `USAGE` no schema `public` e DML nas tabelas — por desenho, ela **não** cria objetos. Migration sempre como dono; nunca conceder `CREATE` ao `crm_app` para "resolver" um erro de migration.
6. Chatwoot e n8n não precisam de mudança para a agenda.

O Muse não tem acesso SSH à VPS, por decisão de Carlos: deploy é sempre pelo roteiro no PC dele, com a chave dele. Senhas, tokens e chaves nunca passam pelo chat.

### 7.2 Deploys deste projeto

| Data       | SHA            | Conteúdo                                           | Resultado                                                                                                                                                                                                      |
| ---------- | -------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 19/12/2026 | `034979f6c857` | PR #6 (API), com a migration do PR #5 já na `main` | `LOAD_CI_IMAGES_OK`, api 200, fe 200 — mas a migration **não** foi aplicada (deploy não rodava migrate)                                                                                                        |
| 19/12/2026 | `c0dbc8073188` | PR #7 (tela)                                       | Deploy OK; listagem da /agenda falhou com "Internal server error" pela migration pendente                                                                                                                      |
| 19/12/2026 | —              | Correção manual na VPS                             | Tentativa como `crm_app` falhou (42501, sem `CREATE` no schema); `resolve --rolled-back` + `migrate deploy` como dono + re-grant ao `crm_app` → `MIGRATE_API_OK`, schema atualizado, /agenda validada sem erro |
| 20/12/2026 | `6f3ab2ca6d3f` | PR #10 (criação por conversa/lead)                 | `LOAD_CI_IMAGES_OK`, api 200, fe 200; botão validado na conversa e no lead                                                                                                                                     |
| 20/12/2026 | `dd4e105ff877` | PR #11 (exportação CSV + documentação)             | `LOAD_CI_IMAGES_OK`; CSV da semana exportado e validado na /agenda                                                                                                                                               |
| 20/12/2026 | `2198c1c42da4` | PR #12 (configuração de disponibilidade)           | Load falhou antes por CRLF nos scripts copiados do Windows, corrigido na VPS; depois `MIGRATE_API_OK`/`LOAD_CI_IMAGES_OK` e seção validada com os valores padrão                                                |
| 20/12/2026 | `ba079aa3d1bc` → `fef30395be7e` | PRs #13/#14 (endpoint público + correção de tenant) | Endpoint respondeu 500 (contexto de tenant em rota pública); após a correção, HTTP 200 só com horários livres                                                                                       |
| 20/12/2026 | `826a24c3538f` | PR #15 (solicitação virando lead)                  | Solicitação de teste criou lead + evento solicitado; teste limpo a pedido de Carlos                                                                                                                             |
| 20/12/2026 | `90e0a7048f7f` | PR #16 (confirmação/recusa/expiração)              | Build images falhou uma vez baixando a fonte IBM Plex Sans do Google Fonts (transitório; rerun verde); migration da retenção aplicada como dono; confirmação validada e teste limpo                            |
| 21/12/2026 | `e57e2471420f` | PR #17 (página pública + privacidade)              | `LOAD_CI_IMAGES_OK`; /agendar e /privacidade validadas em produção (horários, formulário, finalidade, aceite, link da política)                                                                                   |

### 7.3 Checks obrigatórios

Quality Gate e secret scan do CI precisam estar verdes antes de qualquer merge. CodeRabbit revisa, mas não bloqueia. Lição registrada: o Quality Gate pode passar e o Build images falhar depois, porque o build Docker compila também os arquivos de teste; conferir os dois.

## 8. Testes e validação

- **PR #5:** `prisma validate` e `prisma format` (Prisma 6) locais; Quality Gate e secret scan verdes no CI após correção das relações.
- **PR #6:** spec `calendar.service.spec.ts` ampliado para 11 testes: criação com campos novos e auditoria, datas inválidas, técnico e lead de outro tenant, conflito contando deslocamento, encaixe com folga, filtros, transição inválida e cancelamento sem apagar. Rodados localmente em ambiente mínimo com stubs, 11 de 11; gate completo no CI, verde antes do merge.
- **PR #7:** typecheck do componente e formatação locais; teste novo do endpoint de técnicos; gate completo no CI, verde antes do merge.
- **PRs #8/#9:** `bash -n` nos scripts; Quality Gate e secret scan verdes. Sem Build images (só `infrastructure/`).
- **PR #10:** testes do helper de link 2/2, typecheck dos componentes e formatação locais; checks verdes antes do merge; validação em produção do botão e do pré-preenchimento, sem salvar atendimento.
- **PR de fechamento (exportação):** testes novos no spec do calendar para BOM, cabeçalho pt-BR, conversão de fuso, escape de `;`/aspas/quebra de linha, neutralização de fórmula, filtros/tenant e período inválido.
- **Produção:** deploys conferidos pela saída do script (api 200, fe 200, SHA), /agenda validada após a migration (semana vazia, formulário e filtros) e criação por conversa/lead validada após o PR #10.
- **Fase 2:** specs do calendar e da grade pública em ambiente mínimo a cada PR (configuração, não-vazamento de dados no endpoint público, solicitação/deduplicação, confirmação/recusa/expiração, aceite de privacidade) e validação em produção de cada etapa com solicitação de teste e limpeza posterior.
- **Pendente:** teste ponta a ponta com um atendimento real de Carlos (agendar, remarcar, cancelar e concluir só pelo CRM) e a primeira solicitação real pela página pública.

## 9. Histórico de PRs

| PR          | Título                                      | Estado               | Observações                                                                                                                                                                                                          |
| ----------- | ------------------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #5          | Migration aditiva da agenda, fase 1         | Mergeado e deployado | Quality Gate falhou na primeira vez: duas relações Prisma com o lado oposto trocado, contato no lugar de lead, quebrando a geração do Prisma. Correção mínima no schema, migration intacta. Merge SHA `7bc9c54405e4` |
| #6          | API da agenda, fase 1                       | Mergeado e deployado | Só backend, 4 arquivos. Merge SHA `034979f6c857`, deploy junto do PR #5                                                                                                                                              |
| #7          | Tela completa de atendimentos, fase 1       | Mergeado e deployado | Frontend mais endpoint de técnicos. Merge SHA `c0dbc8073188`                                                                                                                                                         |
| #8          | Deploy roda migrations                      | Mergeado             | `load-ci-images-vps.sh` chama `migrate-api-vps.sh` antes do `LOAD_CI_IMAGES_OK`. Merge SHA `7aa85c1a80c2`                                                                                                            |
| #9          | Migration como dono                         | Mergeado             | `migrate-api-vps.sh` roda como dono e re-concede acesso ao `crm_app`. Merge SHA `0e2ef519f75d`                                                                                                                       |
| #10         | Criar atendimento pela conversa e pelo lead | Mergeado e deployado | Botão nas duas telas, vínculos e título pré-preenchidos. Merge SHA `6f3ab2ca6d3f`                                                                                                                                    |
| #11         | Fechamento da fase 1                        | Mergeado e deployado | Exportação CSV com filtros e esta documentação em `docs/`. Merge SHA `dd4e105ff877`                                                                                                                                  |
| #12         | Configuração de disponibilidade (fase 2)    | Mergeado e deployado | `TenantConfig` + tela na /agenda, sem migration. Merge SHA `2198c1c42da4`                                                                                                                                            |
| #13         | Endpoint público de horários livres         | Mergeado e deployado | Só horários, rate limit, sem vazar dado interno. Merge SHA `ba079aa3d1bc`; respondeu 500 em produção (tenant/RLS em rota pública)                                                                                     |
| #14         | Correção do contexto de tenant              | Mergeado e deployado | Leitura dentro de `prisma.withTenant`. Merge SHA `fef30395be7e`, endpoint revalidado com HTTP 200                                                                                                                     |
| #15         | Solicitação pública virando lead            | Mergeado e deployado | Lead + evento solicitado com retenção, deduplicação por WhatsApp. Merge SHA `826a24c3538f`                                                                                                                          |
| #16         | Confirmação, recusa e expiração             | Mergeado e deployado | Migration aditiva `retention_expires_at`, cron de expiração. Merge SHA `90e0a7048f7f`                                                                                                                                |
| #17         | Página pública + privacidade essencial      | Mergeado e deployado | `/agendar` grafite + laranja, `/privacidade`, aceite registrado, honeypot. Merge SHA `e57e2471420f`                                                                                                                  |
| PR 6 (este) | Fechamento da fase 2                        | Em revisão           | Esta documentação atualizada, roteiro de uso da página pública e card da /agenda atualizando o status sem recarregar                                                                                                 |

Regra de trabalho combinada: abrir PR, merge e deploy só com aprovação explícita de Carlos para cada ação; autorização anterior não vira permissão permanente.

## 10. Decisões de Carlos (fase 2) e pendências

As 5 decisões da fase 2 foram respondidas por Carlos em 20/12/2026 e estão em produção (detalhe na seção 2.3): 2 técnicos; 60 min + folga de 20 min editável; solicitação com confirmação dele como padrão (reserva direta como opção); seg–sex 8h–18h30, sáb 8h30–12h30, antecedência de 4h; base em Conselheiro Lafaiete - MG com área ampla de atendimento. Horizonte de 14 dias e retenção de 24h ficaram como padrão configurável.

Pendências que continuam dele:

1. **Feriados:** bloquear manualmente na /agenda (25/12, 01/01 e demais) ou pedir bloqueio automático de feriados.
2. **Divulgação:** colocar o link /agendar no site e na bio do @tiinova.
3. **LGPD restante:** política completa, banner de cookies apontando para ela e decisões de razão social/CNPJ, contato de privacidade e retenção (plano já entregue; o essencial já está na página pública).
4. **Teste real:** primeiro atendimento e primeira solicitação reais pelo fluxo novo.

## 11. Riscos

- **Dupla agenda:** eventos Google/Outlook sincronizados entram sem técnico e hoje não bloqueiam conflito. Se Carlos também agendar por fora, a disponibilidade pública da fase 2 precisa considerá-los ou a fonte de verdade racha.
- **Conflito simultâneo:** a trava é na aplicação, sem constraint no banco; criações simultâneas do mesmo técnico podem passar. Mitigação futura: constraint de exclusão no PostgreSQL.
- **Privacidade e LGPD:** endereço e telefone no evento interno são necessários; a página pública nunca pode vazar esses campos nem permitir inferir cliente por horário ocupado. Observações internas nunca vão para o cliente.
- **Fuso e virada de dia:** sem timezone do tenant, horário público pode deslocar. Tratar desde a fase 2 fixando America/Sao_Paulo.
- **Histórico:** resolvido na fase 1, cancelar virou status; não reintroduzir exclusão física.
- **Deploy sem migration:** já mordeu uma vez (seção 7). Mitigado pelos PRs #8/#9, desde que o checkout da VPS esteja atualizado; conferir `MIGRATE_API_OK` na saída do próximo deploy.
- **Escopo:** transformar `CalendarEvent` em atendimento foi a decisão certa; tabela paralela duplicaria agenda, sync e tela. Manter essa linha nas fases 2 e 3.
- **Abuso na página pública:** endpoint sem autenticação pede rate limit, anti-abuso e retenção curta de horário com expiração, para ninguém travar a agenda com solicitações falsas.
- **Notificação:** confirmação ao cliente continua manual pelo WhatsApp; lembrete automático fica para evolução futura.

## 12. Próximos passos

1. **Revisar, mergear e deployar este PR de fechamento** (documentação + card sem recarregar), conferindo `LOAD_CI_IMAGES_OK` e o SHA na saída.
2. **Bloquear feriados** próximos na /agenda e divulgar o link /agendar no site e na bio do @tiinova.
3. **Teste real:** primeira solicitação de cliente pela página pública, confirmação escolhendo técnico e aviso pelo WhatsApp.
4. **LGPD restante** depois da fase 2, conforme plano entregue.
5. **Fase 3:** API de leitura para o app do técnico, status pelo celular, lembretes e Web Push reaproveitando o `inova-agenda-ai` lendo do CRM, e decisão sobre recorrência para manutenções periódicas.
6. **Manter esta documentação** atualizada a cada PR da agenda, junto das specs 036 e 037.
