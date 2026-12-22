# Segurança n8n — rotação e sincronização (operacional)

Sem colar segredo em chat, commit ou saída de comando. `API_TOKEN`
(plataforma) e `N8N_API_TOKEN` (escopo: só `POST /leads/inbound` e
`POST /conversations/sync`) são gerados por nós, com pelo menos 32
caracteres e distintos entre si.

Os secrets HMAC do Chatwoot **não** são gerados por nós: o Chatwoot gera um
secret próprio para cada webhook, distinto por webhook, e não aceita valor
customizado. São dois, um por workflow do n8n:

- webhook do Chatwoot que chama `lead-inbound` →
  `CHATWOOT_LEAD_WEBHOOK_SECRET`;
- webhook do Chatwoot que chama `sync-conversation` →
  `CHATWOOT_SYNC_WEBHOOK_SECRET`.

O sentido é sempre **Chatwoot → VPS**: copiar o secret que o Chatwoot já
gerou para o `infrastructure/.env` da VPS. Nunca o inverso (não gerar um
valor na VPS e tentar defini-lo no Chatwoot), nunca usar o mesmo valor nos
dois webhooks e nunca trocar um pelo outro.

## Ordem para não quebrar Chatwoot → n8n → CRM

1. No Chatwoot, abrir cada um dos dois webhooks da conta que apontam para o
   n8n (`lead-inbound` e `sync-conversation`) e copiar o secret que o
   Chatwoot gerou para cada um. Não alterar nada no Chatwoot neste passo.
2. No `infrastructure/.env` da VPS, adicionar/atualizar `N8N_API_TOKEN`,
   `CHATWOOT_LEAD_WEBHOOK_SECRET` (secret do webhook `lead-inbound`) e
   `CHATWOOT_SYNC_WEBHOOK_SECRET` (secret do webhook `sync-conversation`),
   sem imprimir valores. A variável única antiga `CHATWOOT_WEBHOOK_SECRET`
   não é mais lida pelos workflows do n8n. Ainda não trocar o `API_TOKEN`.
3. Sincronizar o `infrastructure/docker-compose.yml` na VPS (backup antes;
   a VPS não é checkout git). Recriar só `n8n` e `n8n-worker` com os dois
   arquivos compose (`docker-compose.yml` + `docker-compose.vps.yml`),
   `--profile apps`, `--no-deps` e imagem CI explícita quando aplicável,
   para os containers receberem as duas variáveis novas.
4. No n8n, desativar e excluir o workflow `notify-api` se existir ativo.
   Importar `lead-inbound.json` e `sync-conversation.json` novos (o nó
   "Verify Chatwoot Signature" de cada um lê a sua própria variável),
   conferir que o nó está logo após o Webhook e ativar os dois.
5. Teste real: mandar mensagem de teste por um canal do Chatwoot e confirmar
   lead/conversa no CRM, conferindo as execuções dos dois workflows sem erro
   de assinatura. Teste negativo: `curl` sem assinatura no webhook do n8n
   deve falhar na execução; token do n8n em rota fora do escopo deve receber
   403 da API.
6. Só depois do teste passar, rotacionar o `API_TOKEN` antigo: gerar valor
   novo, atualizar `infrastructure/.env`, recriar `api` e `workers` (únicos
   consumidores de plataforma) com a mesma invocação compose completa e
   confirmar health. O n8n não recebe mais `API_TOKEN`.
7. Revisar execuções recentes do n8n por chamadas desconhecidas aos webhooks
   e ao antigo `notify-api`.

## Escopos enforced no backend

- `API_TOKEN`: somente rotas `@PlatformApi`; qualquer outra rota → 403.
- `N8N_API_TOKEN`: somente as duas rotas de ingestão do Chatwoot, com tenant
  resolvido; qualquer outra rota, inclusive plataforma → 403.
- Webhooks do n8n: assinatura HMAC-SHA256 do Chatwoot sobre
  `{timestamp}.{raw_body}`, janela de 300s, comparação timing-safe, cada
  workflow com o secret do seu próprio webhook do Chatwoot.
