# Spec 049 — SSRF no webhook de saída + /config mascarado só ADMIN, segredo distinto

Base: `main` em `ff7c66a` (merge do PR #46). PR pequeno, sem merge automático:
aguarda aprovação de Carlos.

## Causa (evidência no código)

1. **SSRF no webhook de saída** (`webhook-subscriptions`): o DTO aceitava
   qualquer URL (`@IsUrl({ require_tld: false })`, inclusive `http://`,
   `localhost` e IP privado) e o `dispatch` fazia `fetch(sub.url)` sem
   timeout, seguindo redirect por padrão. Um ADMIN/MANAGER (ou uma conta
   comprometida) podia apontar a assinatura para
   `http://169.254.169.254/...`, `http://localhost:9401/...` ou rede
   interna da VPS e a API faria a requisição por dentro, assinada com HMAC.
   Sem timeout, um destino lento segurava o dispatch indefinidamente.
2. **`/config` vazava segredo em claro**: `GET /config/:key` era
   ADMIN **e MANAGER** e devolvia o valor cru de `tenant_configs` — onde
   moram `chatwootWebhookSecret` e `n8nWebhookSecret`. `GET /config` e a
   resposta do `PUT /config` também devolviam o valor cru.
3. **Segredo compartilhado**: nada impedia gravar o **mesmo** segredo em
   `chatwootWebhookSecret` e `n8nWebhookSecret`; vazando um, os dois
   webhooks de entrada caem juntos.

## Regra nova (backend é a única fonte)

### Webhook de saída (SSRF)

- Só `https://`, sem credencial embutida (`user:pass@`), porta 443
  (explícita ou implícita). Hostname precisa ter TLD; `localhost`,
  `*.localhost`, `*.local` e `*.internal` são recusados.
- IP literal privado/reservado é recusado: loopback, RFC1918, link-local
  (incl. `169.254.169.254`), CGNAT `100.64/10`, documentação, multicast,
  reservado, IPv6 loopback/ULA/link-local/multicast e IPv4 mapeado em IPv6.
- Hostname é resolvido no backend (DNS, todos os endereços A/AAAA): se
  **qualquer** endereço for privado/reservado, ou a resolução falhar, a URL
  é recusada (fail-closed).
- Validação em três pontos: DTO (só https), `create`/`update` do service
  (autoridade, com DNS) e de novo no `dispatch` (assinatura antiga/legada
  ou DNS que mudou não dispara; pula com log, sem derrubar os demais).
- `dispatch` com timeout de 5s (`AbortSignal.timeout`) e
  `redirect: 'error'` (redirect para dentro não é seguido).

Resíduo conhecido, fora deste PR pequeno: entre a resolução de validação e
o `fetch`, um DNS malicioso pode trocar o endereço (rebinding TOCTOU).
Fechar isso exige fixar o IP validado no agente HTTP; fica registrado como
próximo passo se Carlos quiser.

### /config

- `GET /config`, `GET /config/:key` e `PUT /config`: **só ADMIN**
  (SUPER_ADMIN de plataforma segue o bypass existente do `RolesGuard`).
  MANAGER perde o `GET /config/:key`.
- Resposta da API sempre mascarada para chave de segredo
  (`secret|token|password|passwd|api-key|credential|private-key`, sem
  diferenciar maiúsculas), inclusive campo de segredo aninhado em objeto:
  valor vira `********`. Chave comum continua em claro.
- O mascaramento é só na borda da API: a leitura interna
  (`TenantConfigService.get`, usada para conferir a assinatura dos
  webhooks de entrada) continua devolvendo o valor real.
- Gravar `********` como valor de chave de segredo é recusado (não
  sobrescreve o segredo real com a máscara num round-trip de tela).
- **Segredo distinto**: `chatwootWebhookSecret` e `n8nWebhookSecret` não
  podem ter o mesmo valor; gravar um igual ao outro responde 400.

### Anti-replay nos webhooks de entrada (Chatwoot/n8n)

Hoje a assinatura é HMAC do corpo puro, sem timestamp: uma requisição
capturada pode ser repetida e recria lead/conversa. Sem quebrar o
remetente atual (n8n assina o corpo puro):

- Se vier `x-chatwoot-timestamp` / `x-n8n-timestamp` (segundos Unix), a
  assinatura passa a ser HMAC de `v1:<timestamp>:<corpo>`, com janela de
  ±300s; fora da janela, 401.
- Assinatura com timestamp já vista nos últimos 10 minutos é recusada
  (cache em memória do processo; API roda em instância única — se escalar,
  mover para Redis/DB).
- Sem timestamp, o comportamento legado segue igual. Ativação completa =
  o workflow do n8n passar a enviar o timestamp e assinar o formato novo;
  depois disso dá para tornar o timestamp obrigatório em PR seguinte.

### Token de acompanhamento do cliente

Já era forte (32 bytes aleatórios, só hash no banco, expiração, revogação,
404 genérico, token no fragmento `#`). Falta: gerar link novo não revogava
o anterior — vários tokens vivos para o mesmo atendimento. Agora criar um
link revoga os anteriores ainda ativos do mesmo atendimento (um token
ativo por vez).

### Purge LGPD

O purge já apagava soft-deleted vencido, refresh token morto e audit log
antigo. Entra também, no mesmo corte de retenção e por tenant (RLS):

- link de acompanhamento expirado ou revogado há mais que a retenção
  (hash de token morto não fica para sempre);
- hash de token de aceite de proposta/OS expirado há mais que a retenção
  é limpo (`acceptanceTokenHash = null`), sem apagar o documento.

Apagar dado de negócio não soft-deleted (conversa, mensagem, evento)
continua fora: é decisão de política de retenção, não deste PR.

## Fora de escopo

- Sem migration, sem tabela nova (logo sem RLS novo), sem mudança de
  frontend (nenhuma tela chama `/config` nem `/webhook-subscriptions`).
- Outros `fetch` de saída têm destino fixo no código (Telegram, ViaCEP,
  Microsoft Graph) e não são SSRF por entrada do usuário.
- Tamanho mínimo de segredo e pinning de IP (TOCTOU) ficam para decisão
  separada.

## Critério de pronto (TDD)

Teste que falha primeiro, depois verde, provando direto no backend:

1. `create` recusa `http://`, IP privado/loopback/link-local, `localhost`
   e porta diferente de 443, sem gravar nada.
2. Validador recusa hostname cujo DNS resolve para IP privado (resolver
   injetado no teste) e aceita hostname público https.
3. `dispatch` não chama `fetch` para assinatura legada insegura e chama
   com `redirect: 'error'` + `signal` de timeout para a segura.
4. `/config`: MANAGER/SUPPORT/SALES/VIEWER levam 403 nos três handlers
   (RolesGuard direto), ADMIN passa.
5. `GET`/`PUT` de `/config` nunca devolvem o segredo em claro; chave
   comum segue em claro; leitura interna segue crua.
6. Gravar segredo igual ao do outro webhook responde 400; distinto grava.
7. Anti-replay: timestamp fora da janela e repetição da mesma requisição
   assinada com timestamp são recusados; legado sem timestamp segue.
8. Link de acompanhamento novo revoga o anterior do mesmo atendimento.
9. Purge apaga link de acompanhamento morto e limpa hash de aceite
   expirado, sempre filtrando por tenant.
10. Suíte do backend, typecheck, lint dos arquivos tocados e build de
    produção (`nest build`, que exclui `*.spec.ts`) verdes no commit do PR.
