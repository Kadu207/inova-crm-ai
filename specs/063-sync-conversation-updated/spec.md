# Spec 063 — Sync conversation_updated (conversationId)

## Problema (evidência 2026-12-26)

Após ligar `CHATWOOT_HMAC_REQUIRED=true`, o workflow Sync novo falhou com
401 em evento `conversation_updated` (execução #57153): o corpo do Chatwoot
traz o id da conversa no topo (`id`), sem `conversation.id`; o node Config
Context do Sync não tinha o fallback `body.id`/`id` que o Lead já tinha e
mandava `conversationId: null`. O guard comparava `Number(null)=0` com o id
assinado e recusava. Correção aplicada na UI do n8n e provada Succeeded às
22:48; este PR versiona a correção para não voltar num reimport.

## Escopo

- `n8n/workflows/sync-conversation.json`: `conversationId` com o mesmo
  fallback do Lead (`body.conversation.id || conversation.id || body.id || id`);
  `jsonBody` omite `conversationId` nulo (`|| undefined`).
- `backend/src/auth/jwt-auth.guard.ts`: amarração payload×corpo assinado
  trata `conversationId: null` como ausente (`!= null`). Presente e
  divergente continua 401 — sem afrouxar a amarração.
- Testes: `conversation_updated` com id no topo e `conversationId: null`
  aceito; `conversationId` presente divergente recusado (acesso negado).

## Fora de escopo

Secret, flags HMAC/BLOCK_ENV, outros workflows, deploy (etapa própria com
aprovação de Carlos; produção já corrigida na UI).

## Critério de pronto

CI verde no PR (quality gate, secret scan, build api+frontend) e testes do
guard cobrindo os dois casos acima.
