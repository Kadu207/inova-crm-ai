# Instagram DM — checklist (Chatwoot)

Conta Instagram da Inova TI: **[@tiinova](https://www.instagram.com/tiinova/)**.

Canal entra só pelo Chatwoot `chat-crm`. O CRM já normaliza `Channel::Instagram` para `instagram` e mostra o filtro **Instagram** em `/atendimento`.

Enquanto as credenciais Meta não existirem, o inbox fica desligado. WhatsApp Evolution, Telegram e o widget do site não dependem deste checklist.

## Método: Instagram Business Login

O Chatwoot da Inova TI está na **v4.19.1**. Desde a v4.1, o método recomendado é o **Instagram Business Login** — não o fluxo antigo via Facebook Login.

- Pré-requisitos oficiais: uma conta Facebook válida e uma conta Instagram **profissional**. Não é preciso vincular uma Página do Facebook para conectar.
- Permissões do fluxo atual: `instagram_business_basic` e `instagram_business_manage_messages` (e `human_agent`, se for usar a janela estendida de atendimento). A permissão antiga `instagram_manage_messages` não é a deste fluxo.

Fonte: https://developers.chatwoot.com/self-hosted/configuration/features/integrations/instagram-via-instagram-business-login

## Valores da Inova TI

| Campo | Valor |
| --- | --- |
| Chatwoot | `https://chat-crm.inovatitech.com.br` |
| App config do Instagram | `https://chat-crm.inovatitech.com.br/super_admin/app_config?config=instagram` |
| Callback de webhook (Meta) | `https://chat-crm.inovatitech.com.br/webhooks/instagram` |
| Redirect URL (Business Login) | `https://chat-crm.inovatitech.com.br/instagram/callback` |
| Webhook do CRM (já existe, não mexer) | `https://n8n-crm.inovatitech.com.br/webhook/lead-inbound` |
| Conta | `@tiinova` (profissional) |

## App Meta

- [ ] Em developers.facebook.com: **Create App → Other → Business**
- [ ] Nome do app + conectar à conta comercial (Business Portfolio) da Inova TI
- [ ] Adicionar o produto **Instagram** na home do app
- [ ] Definir uma **Privacy Policy URL** válida nas configurações do app (sem ela, a Meta pode desativar o acesso à API)

## Chatwoot (super admin)

- [ ] Copiar **Instagram App ID** e **Instagram App Secret** do painel Meta
- [ ] Colar os dois em `https://chat-crm.inovatitech.com.br/super_admin/app_config?config=instagram`
- [ ] Definir o `INSTAGRAM_VERIFY_TOKEN` no mesmo app_config (string secreta, gerada pela Inova TI — não commitar)

## Webhooks no app Meta

- [ ] Callback URL: `https://chat-crm.inovatitech.com.br/webhooks/instagram`
- [ ] Verify token: o mesmo `INSTAGRAM_VERIFY_TOKEN` do passo anterior
- [ ] Assinar os eventos: `messages`, `messaging_seen`, `message_reactions`
- [ ] App em modo **Live** (sem isso, webhook não chega)

## Instagram Business Login

- [ ] Redirect URL: `https://chat-crm.inovatitech.com.br/instagram/callback`
- [ ] Conferir se a Frontend URL do Chatwoot bate com o domínio acima (divergência gera erro `Invalid redirect_uri`)

## Teste antes de produção

- [ ] Adicionar testadores: **App Roles → Add People → Instagram Tester** (incluir o próprio @tiinova e uma conta pessoal para enviar DM de teste)
- [ ] Inbox **Instagram** na account 1
- [ ] Membros do time Atendimento
- [ ] Webhook da account continua em `https://n8n-crm.inovatitech.com.br/webhook/lead-inbound`
- [ ] Mensagem de teste aparece em `/atendimento` filtro Instagram
- [ ] Resposta enviada pelo Chatwoot (não pela UI do CRM) e entrega confirmada

## Produção

- [ ] Solicitar **Advanced Access** de `instagram_business_basic` e `instagram_business_manage_messages` no App Review da Meta (exige Business Verification do portfólio)
- [ ] Só depois da aprovação as DMs de clientes sem papel no app chegam; até lá, funciona apenas para contas com papel/testadoras

## Erros comuns (doc oficial)

- **Insufficient Developer Role** → adicionar o usuário Instagram em Meta Dashboard → App Roles → Roles → Add People (Instagram ID)
- **API Access Deactivated** → Privacy Policy URL inválida ou ausente
- **Failed to exchange token** → conta testadora não adicionada ao app
- **400 Session Invalid** → instabilidade da Meta; tentar de novo depois

Segredos ficam no painel Meta / app_config do Chatwoot. Não commitar token.
