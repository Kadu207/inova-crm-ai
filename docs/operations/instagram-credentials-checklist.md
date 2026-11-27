# Instagram DM — checklist (Chatwoot)

Conta Instagram da Inova TI: **[@tiinova](https://www.instagram.com/tiinova/)**.

Canal entra só pelo Chatwoot `chat-crm`. O CRM já normaliza `Channel::Instagram` para `instagram` e mostra o filtro **Instagram** em `/atendimento`.

Enquanto as credenciais Meta não existirem, o inbox fica desligado. WhatsApp Evolution, Telegram e o widget do site não dependem deste checklist.

## Conta

- [ ] Conta **@tiinova** profissional, ligada a uma Página do Facebook da Inova TI
- [ ] App Meta com produto Instagram + permissão `instagram_manage_messages`
- [ ] Usuário de teste ou app em modo live

## Chatwoot

- [ ] Inbox **Instagram** na account 1
- [ ] Membros do time Atendimento
- [ ] Webhook da account continua em `https://n8n-crm.inovatitech.com.br/webhook/lead-inbound`

## CRM

- [ ] Mensagem de teste aparece em `/atendimento` filtro Instagram
- [ ] Resposta enviada pelo Chatwoot (não pela UI do CRM)

Segredos ficam no painel Meta / Chatwoot. Não commitar token.
