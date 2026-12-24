# Spec 046 — Roteamento do slatec pelo túnel Cloudflare

## Problema (evidência)

Em 2026-12-24, `https://slatec.inovatitech.com.br/` abriu a página
"Inova Agenda AI" — idêntica à de `https://app.inovatitech.com.br/`
(outro projeto de Carlos, PWA de agenda) — e o login falhou com
"Failed to fetch". O app do técnico não apareceu.

Causa: o slatec foi criado como **registro DNS tipo A** apontando para o
IP público da VPS (`128.140.77.31`, com proxy). O frontend do CRM não
escuta nas portas públicas 80/443 da VPS: ele escuta só em
`127.0.0.1:9400` e é exposto pelo **túnel Cloudflare**
(`infrastructure/cloudflare-tunnel-ingress.example.yml`). Um registro A
para o IP da VPS entrega a requisição ao servidor web padrão da origem,
que serve o outro projeto (agenda) — por isso slatec e app mostravam a
mesma página. O middleware do spec 044 (raiz do slatec → `/app-tecnico`)
nunca viu a requisição, porque ela nunca chegou ao frontend do CRM.

A correção de CORS do spec 045 continua válida (a origem do slatec
precisa estar permitida na API), mas ela sozinha não resolve: o login
que falhava era o da página da agenda, não o do CRM.

## Correção

- `slatec.inovatitech.com.br` passa a ser **hostname público do túnel**
  do CRM: ingress `slatec.inovatitech.com.br → http://127.0.0.1:9400`
  (antes do catch-all 404) e DNS como **CNAME para o túnel**
  (`<tunnel-id>.cfargotunnel.com`, proxied), substituindo o registro A.
- Script versionado `infrastructure/scripts/slatec-tunnel-route.sh`
  faz isso na VPS com backup do config do cloudflared, validação do
  ingress, restart só do `cloudflared`, prova local (Host slatec no
  frontend responde o app do técnico, não a agenda), troca do DNS via
  `cloudflared tunnel route dns --overwrite-dns` e prova pública
  (slatec abre o técnico, manifest com `start_url: "/"`, CRM continua
  200 e `app.inovatitech.com.br` continua servindo a agenda).
- Se o túnel for gerenciado pelo painel (sem config local) ou faltar
  permissão, o script para com marcador claro e nada é alterado; a
  alternativa é o painel Zero Trust (Public Hostname), documentada em
  `docs/pwa-tecnico-slatec.md`.

## Fora de escopo

- `app.inovatitech.com.br` é outro projeto: nenhum arquivo, host, DNS,
  vhost ou configuração dele é tocado. A prova pública apenas lê a
  página dele para confirmar que continua no ar.
- Sem mudança de código do CRM, sem migration, sem secret novo.
- Não criar registro A/AAAA para o slatec nem abrir portas 80/443 do
  frontend do CRM na VPS.

## Critério de pronto (evidência)

- Script testado localmente com config falso e comandos simulados:
  inserção do ingress antes do catch-all, idempotência (rodar de novo
  não duplica), divergência aborta sem alterar, `bash -n` limpo.
- Pós-execução na VPS: `SLATEC_TUNNEL_OK`, slatec abrindo o app do
  técnico, manifest `start_url: "/"`, CRM 200 e app (agenda) intacto.
- Quality Gate e Secret scan do PR verdes.
