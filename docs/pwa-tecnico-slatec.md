# PWA do técnico — slatec.inovatitech.com.br (spec 044)

O app do técnico vira PWA instalável ("Inova Técnico") em dois endereços:

- **https://slatec.inovatitech.com.br/** — endereço oficial do técnico.
  A raiz abre direto o app do técnico (middleware por host). **Este
  subdomínio ainda precisa ser criado por Carlos** (checklist abaixo);
  este documento não afirma que ele já existe.
- **https://crm.inovatitech.com.br/app-tecnico** — continua funcionando e
  já é instalável a partir daí, sem depender do DNS novo.

`app.inovatitech.com.br` é outro projeto (PWA de agenda) e não é usado
aqui. O manifest é gerado por host (`/app-tecnico/manifest.webmanifest`):
no slatec `start_url`/`scope` = `/`; no CRM `start_url` =
`/app-tecnico` com `scope` = `/` (login dentro do app instalado).

Service worker (`/tecnico-sw.js`): cacheia só casca estática pública
(assets com hash, ícones, manifest). **Nunca** cacheia API, login nem
dado de cliente; sem rede, navegação mostra página offline estática.

## Checklist para Carlos criar o slatec (depois do merge/deploy desta spec)

1. **DNS + túnel** (mesmo padrão dos outros hosts `*-crm`, Cloudflare
   Tunnel apontando para a porta dedicada do slatec, `127.0.0.1:64010`
   — spec 047; a 9400 continua sendo a do CRM):
   - ⚠️ **Nunca criar registro A/AAAA do slatec para o IP da VPS**
     (spec 046): o frontend do CRM só escuta em localhost (9400 CRM / 64010 slatec), então
     o A cai no servidor padrão da origem e abre **outro projeto**
     (o app de agenda de `app.inovatitech.com.br`). Foi o que aconteceu
     em 2026-12-24. O slatec tem que ser CNAME para o túnel.
   - Caminho scriptado na VPS:
     `bash infrastructure/scripts/slatec-tunnel-route.sh` (backup do
     config, ingress validado, restart só do cloudflared, DNS trocado
     para o túnel e prova pública; sucesso = `SLATEC_TUNNEL_OK`).
   - Pelo painel: Zero Trust → Networks → Tunnels → túnel do CRM →
     Public Hostname → Add: Subdomain `slatec`, Domain
     `inovatitech.com.br`, Service `http://127.0.0.1:64010`. O painel cria
     o registro DNS (CNAME para o túnel, proxied) sozinho. Se já existir
     registro A do slatec, apagar **só ele** antes (não tocar no `app`).
   - Ou pelo arquivo de ingress da VPS (`/etc/cloudflared/config.yml`),
     adicionando **antes** do catch-all 404 (exemplo já atualizado em
     `infrastructure/cloudflare-tunnel-ingress.example.yml`):
     ```yaml
     - hostname: slatec.inovatitech.com.br
       service: http://127.0.0.1:64010
     ```
     e criando o DNS com `cloudflared tunnel route dns <nome-do-tunel> slatec.inovatitech.com.br`,
     depois reiniciando o `cloudflared`.
   - Conferir: `https://slatec.inovatitech.com.br/` abre a tela do app do
     técnico (pede login se não houver sessão) e
     `https://slatec.inovatitech.com.br/app-tecnico/manifest.webmanifest`
     responde com `"start_url": "/"`.
2. **CORS da API**: o navegador no slatec chama `api-crm` de outra origem,
   então a origem `https://slatec.inovatitech.com.br` precisa estar
   permitida no `.env` da VPS, de um destes jeitos (spec 045):
   anexada à variável `CORS_ORIGINS` mantendo as origens atuais, ex.:
   `CORS_ORIGINS=https://crm.inovatitech.com.br,https://slatec.inovatitech.com.br`,
   ou na variável aditiva
   `CORS_ORIGINS_EXTRA=https://slatec.inovatitech.com.br` (a API soma as
   duas listas; antes da spec 045 a variável extra era ignorada e o login
   falhava com "Failed to fetch"). Depois recriar só a API (sempre com os
   dois arquivos de compose, `--profile apps`, `--no-deps` e imagem CI
   explícita — regra do overlay). Sem isso o login no slatec falha no
   navegador. `app.inovatitech.com.br` é outro projeto: não entra nesta
   lista e nada dele é alterado.
3. **Link do lembrete** (opcional): `FIELD_APP_URL=https://slatec.inovatitech.com.br/`
   no `.env` da VPS para a mensagem do Telegram apontar para o slatec.
   Sem a variável, o lembrete usa `https://crm.inovatitech.com.br/app-tecnico`.
4. **Instalar no celular**: abrir o slatec no Chrome/Android ou
   Safari/iPhone → menu → "Adicionar à tela inicial"/"Instalar app".
   Ícone "Técnico" abre em tela cheia, direto na rota do dia.

## Rota do dia e lembretes (resumo operacional)

- **Rota**: botão "Abrir rota do dia no mapa" e "Como chegar" por
  atendimento. Links montados no backend a partir dos endereços; sem
  rastreamento e sem pedir localização — o app de mapas usa a posição
  atual só se o técnico autorizar lá. Atendimento sem endereço fica fora
  da rota completa.
- **Lembrete Telegram**: gestor configura por técnico no layout B do app
  (ligar, antecedência em minutos, id numérico do chat do técnico com o
  bot @InovaCRMAtendimentoBot — o técnico precisa ter iniciado conversa
  com o bot). Cron a cada 5 min envia uma vez por atendimento
  (idempotente, auditado em `field_reminder_deliveries` + `audit_logs`).
  Sem chat id ou sem `TELEGRAM_BOT_TOKEN` no ambiente, o lembrete fica
  `SKIPPED` auditado e nada é enviado para destino errado. Nenhum secret
  novo: é o mesmo token já usado nos avisos de agendamento/SLA.
