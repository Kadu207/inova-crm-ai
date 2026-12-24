# Spec 044 — PWA do técnico (slatec), mapa de rota do dia e lembretes Telegram

Pedido de Carlos (2026-12-24): PWA instalável do app do técnico em
**slatec.inovatitech.com.br** (subdomínio que ele vai criar; o
`app.inovatitech.com.br` é outro projeto e não é tocado), mapa de rota do
dia e lembretes pelo Telegram. Instagram dentro do CRM fica para depois.

Base: `main` em `113eaef8adb0` (specs 041/042 em produção). App do técnico
já existe em `/app-tecnico` (spec 038, híbrido A/B, foto/assinatura).

## Escopo

### 1. PWA instalável do técnico

- Manifest próprio do técnico, gerado por host
  (`frontend/app/app-tecnico/manifest.webmanifest/route.ts` +
  `frontend/lib/pwa-tecnico.ts`):
  - Em `slatec.inovatitech.com.br`: `id`/`start_url`/`scope` = `/`
    (a raiz do slatec abre o app do técnico via middleware).
  - Em qualquer outro host (ex.: `crm.inovatitech.com.br`):
    `start_url`/`id` = `/app-tecnico`, `scope` = `/` para o login
    (`/login`, fora de `/app-tecnico`) continuar dentro do app instalado
    em vez de cair numa aba do navegador.
  - Nome "Inova Técnico", `display: standalone`, tema grafite `#141416`
    (paleta do site), ícones existentes 192/512 (any+maskable) e
    apple-touch-icon. Nenhum ícone novo/binário novo.
- Middleware (`frontend/middleware.ts`): só no host slatec, `/` é
  reescrito para `/app-tecnico`. Nenhuma outra rota/host muda; o CRM em
  `crm.inovatitech.com.br` fica idêntico.
- Service worker (`frontend/public/tecnico-sw.js`), registrado só na tela
  do técnico (`ServiceWorkerRegister`):
  - **Nunca** cacheia API autenticada, `/api/`, login, nem qualquer
    resposta com dado do cliente: requisições não-GET, cross-origin e de
    API passam direto para a rede.
  - Cacheia só casca estática pública: manifest, ícones e assets
    `/_next/static/` (hash no nome), network-first para navegação com
    fallback offline mínimo (`/app-tecnico` casca já visitada não é
    cacheada com dado — navegação sem rede mostra página offline
    estática embutida no SW, sem dado nenhum).
  - `skipWaiting` + `clients.claim`, cache versionado com limpeza dos
    antigos na ativação. Header `Service-Worker-Allowed: /` e
    `Cache-Control: no-cache` para o arquivo do SW (next.config).
- Documentação de DNS/proxy em `docs/pwa-tecnico-slatec.md` com checklist
  exato para Carlos (registro DNS, ingress do túnel para
  `127.0.0.1:9400`, origem nova em `CORS_ORIGINS`). **Não se afirma que o
  DNS já existe**; sem ele, o PWA já funciona instalável a partir de
  `crm.inovatitech.com.br/app-tecnico`.
- Exemplo de ingress (`infrastructure/cloudflare-tunnel-ingress.example.yml`)
  e `infrastructure/.env.example` ganham a entrada slatec (exemplo, não
  aplica nada em produção).

### 2. Mapa de rota do dia (backend decide, frontend só linka)

- `GET /calendar/field/route?date=AAAA-MM-DD[&technicianId=...]`
  (`FieldRouteRemindersService.getDayRoute`):
  - Papel vem do banco (como spec 038): SUPPORT só a própria rota
    (pedir a de outro = 403); MANAGER/ADMIN/SUPER_ADMIN podem pedir a de
    um técnico do tenant (`technicianId` fora do tenant = 404);
    SALES/VIEWER = 403. Guard `@Roles` é a primeira barreira.
  - Dia interpretado em America/Sao_Paulo (UTC-3 fixo, sem horário de
    verão desde 2019 — mesmo critério do relatório SLA).
  - Paradas: atendimentos do dia atribuídos ao técnico, status
    CONFIRMED/EN_ROUTE/IN_PROGRESS, ordem cronológica. Cancelado,
    concluído, não realizado e solicitado (não confirmado) ficam fora.
  - Cada parada traz `mapsUrl` (Google Maps Directions `api=1`,
    `destination=<endereço>`) montado **no backend**; parada sem
    endereço vem com `mapsUrl: null` e fica fora da rota completa.
  - `routeUrl`: rota completa do dia (destino = última parada com
    endereço, `waypoints` = paradas intermediárias com endereço, na
    ordem). **Sem origem**: nenhum rastreamento, nenhuma localização do
    aparelho é pedida, lida ou guardada; o provedor usa a posição atual
    só se o técnico autorizar no app de mapas. Sem chave externa.
- Tela do técnico mostra "Rota do dia" (link da rota completa + link
  "Como chegar" por atendimento) a partir dessa resposta; nenhum cálculo
  de regra no frontend.

### 3. Lembretes Telegram (configurável, idempotente, auditado)

- Tabelas novas (migration `20261224180000_field_reminders_rls`, RLS
  forçada + política `tenant_isolation` + grants mínimos a `crm_app` na
  mesma migration, padrão specs 038/040):
  - `field_reminder_configs`: por técnico do tenant — `enabled`,
    `lead_minutes` (antecedência, 5–1440, padrão 60),
    `telegram_chat_id` (destino do técnico, opcional), `updated_by_id`.
    Único `(tenant_id, user_id)`.
  - `field_reminder_deliveries`: uma linha por lembrete devido —
    `calendar_event_id`, `user_id`, `lead_minutes` (snapshot),
    `event_starts_at` (snapshot: reagendar gera lembrete novo),
    `scheduled_for`, `status` (PENDING/SENT/FAILED/SKIPPED), `attempts`,
    `sent_at`, `last_error`. Único
    `(tenant_id, calendar_event_id, user_id, lead_minutes, event_starts_at)`
    = idempotência no banco: rodar o cron duas vezes não duplica envio.
- API (regra só no backend, papel do banco):
  - `GET /calendar/field/reminders/configs` — gestor lista configs do
    tenant; técnico vê **só a própria**.
  - `PUT /calendar/field/reminders/configs/:userId` — **só gestor**
    (ADMIN/MANAGER/SUPER_ADMIN) configura (ligar/desligar, antecedência,
    chat id). Técnico configurando (a si ou a outro) = 403; SALES/VIEWER
    = 403; usuário fora do tenant ou inativo = 404; antecedência fora de
    5–1440 ou chat id inválido = 400. Mudança gera auditoria
    (`audit_logs`, entity `field_reminder_config`).
  - `GET /calendar/field/reminders/deliveries` — técnico só as próprias
    entregas; gestor pode filtrar por `technicianId`.
- Envio: cron a cada 5 minutos (`@Cron('*/5 * * * *')`, mesmo padrão do
  SLA) varre tenants ativos; para cada config ligada, atendimentos
  CONFIRMED atribuídos ao técnico com início em `(agora, agora+lead]`
  geram a entrega (insert idempotente) e disparam pelo bot existente
  `@InovaCRMAtendimentoBot` (`TELEGRAM_BOT_TOKEN` já usado nas specs
  036/040 — **nenhum secret novo**), para o `telegram_chat_id` do
  técnico. Mensagem: título, horário (Brasília), endereço e link de
  mapas quando houver endereço.
  - Sem token no ambiente ou sem chat id configurado = entrega
    `SKIPPED` auditada + log, **nunca** envia para destino errado
    (não usa o chat de aviso de agendamento como fallback).
  - Falha de envio = `FAILED` com `attempts+1`; cron seguinte tenta de
    novo na **mesma linha** até 3 tentativas; `SENT` nunca reenvia.
  - Cada desfecho gera auditoria (`audit_logs`, entity
    `field_reminder_delivery`) além da própria linha de entrega.
- Tela: gestor configura lembrete do técnico selecionado (ligar,
  antecedência, chat id) no layout B; técnico vê o estado do próprio
  lembrete no layout A. Frontend só apresenta e chama a API.

## Fora de escopo

- Criar o DNS/ingress do slatec (passo de Carlos, checklist no doc).
- `app.inovatitech.com.br` (outro projeto), Instagram no CRM.
- Rastreamento de localização, geolocalização do aparelho, otimização de
  ordem de paradas, mapa embutido, chave de provedor de mapas.
- Push notification (Web Push/VAPID), lembrete para o cliente final,
  lembrete por WhatsApp/e-mail.
- Cache offline de dados do atendimento (só casca estática pública).

## Critérios de pronto (prova)

- TDD: testes novos falham antes, verdes depois.
- Acesso negado direto na API (guard + serviço): SALES/VIEWER fora de
  rota/lembretes; técnico não configura lembrete nem vê rota/entregas de
  outro; gestor não é barrado do que é dele.
- Migration com RLS nas duas tabelas novas + teste de isolamento entre
  tenants (leitura da SQL da migration, padrão 038/040; e, se houver
  Postgres local disponível, prova em banco real como nas specs
  anteriores).
- Idempotência: segunda passada do cron não cria segunda entrega nem
  reenvia `SENT`; reagendamento (novo `startsAt`) gera lembrete novo.
- Manifest coerente nos dois hosts; SW sem cache de API/autenticado
  (teste lê o arquivo e barra padrões proibidos).
- Suítes completas backend/frontend, typecheck e builds de produção
  (backend `nest build`, frontend `next build`) verdes no commit do PR.
- PR draft, sem merge e sem deploy; checklist slatec entregue a Carlos.
