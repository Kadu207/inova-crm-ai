# Segurança n8n — rotação e sincronização (operacional)

Sem colar segredo em chat, commit ou saída de comando. Gerar valores novos com
pelo menos 32 caracteres, distintos entre si: `API_TOKEN` (plataforma),
`N8N_API_TOKEN` (escopo: só `POST /leads/inbound` e
`POST /conversations/sync`) e `CHATWOOT_WEBHOOK_SECRET` (HMAC do Chatwoot).

## Ordem para não quebrar Chatwoot → n8n → CRM

1. No Chatwoot, abrir o webhook da conta que aponta para o n8n e definir o
   secret dele como o novo `CHATWOOT_WEBHOOK_SECRET`. O workflow antigo ignora
   a assinatura, então nada quebra neste passo.
2. No `infrastructure/.env` da VPS, adicionar/atualizar `N8N_API_TOKEN` e
   `CHATWOOT_WEBHOOK_SECRET` (sem imprimir valores). Ainda não trocar o
   `API_TOKEN`.
3. Deploy da API com este PR e sincronização do
   `infrastructure/docker-compose.yml` na VPS (backup antes; a VPS não é
   checkout git). Recriar só `api`, `n8n` e `n8n-worker` com os dois arquivos
   compose (`docker-compose.yml` + `docker-compose.vps.yml`), `--profile
   apps`, `--no-deps` e imagem CI explícita da API.
4. No n8n, desativar e excluir o workflow `notify-api` se existir ativo.
   Importar `lead-inbound.json` e `sync-conversation.json` novos, conferir
   que o nó "Verify Chatwoot Signature" está logo após o Webhook e ativar.
5. Teste real: mandar mensagem de teste por um canal do Chatwoot e confirmar
   lead/conversa no CRM. Teste negativo: `curl` sem assinatura no webhook do
   n8n deve falhar na execução; token do n8n em rota fora do escopo deve
   receber 403 da API.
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
  `{timestamp}.{raw_body}`, janela de 300s, comparação timing-safe.
