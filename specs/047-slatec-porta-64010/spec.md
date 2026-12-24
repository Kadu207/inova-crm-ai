# Spec 047 — Porta dedicada 64010 para o slatec

## Problema (evidência)

Em 2026-12-24, mesmo depois de Carlos criar o túnel e a rota
`slatec.inovatitech.com.br` (CNAME para o túnel) no painel Cloudflare,
`https://slatec.inovatitech.com.br/` continuou abrindo a página
"Inova Agenda AI" — o app de agenda de `app.inovatitech.com.br`, outro
projeto. Localmente na VPS, o frontend do CRM já provou responder o
app do técnico para o Host do slatec em `127.0.0.1:9400`
(`frontend local OK`, spec 046), ou seja: a requisição pública ainda
não está chegando a esse frontend.

Decisão de Carlos (2026-12-24): usar outra porta para o CRM —
**64010** — e configurar essa porta na rota do Cloudflare, para o
slatec ter uma origem dedicada e inequívoca, separada da porta 9400
do CRM e de qualquer outro serviço da VPS.

## Correção

- O frontend do CRM publica uma **segunda porta só em localhost**:
  `127.0.0.1:64010:3000`, além da atual `127.0.0.1:9400:3000`
  (`infrastructure/docker-compose.vps.yml`). Mesmo container, mesma
  imagem; o middleware por host (spec 044) continua decidindo:
  Host `slatec...` abre o app do técnico, Host `crm...` abre o CRM.
- A rota/hostname público do slatec no túnel Cloudflare passa a
  apontar para **`http://127.0.0.1:64010`** (painel Zero Trust, passo
  de Carlos; exemplo de ingress e script atualizados para 64010).
- A porta 9400 e o hostname `crm.inovatitech.com.br` não mudam.
- 64010 **não** é aberta ao público: bind só em `127.0.0.1`, acesso
  externo apenas pelo túnel, como as demais portas 940x.

## Fora de escopo

- `app.inovatitech.com.br` é outro projeto: nenhum arquivo, host,
  DNS, vhost, porta ou configuração dele é tocado. A prova apenas lê
  a página dele para confirmar que continua no ar.
- Sem mudança de código do CRM, sem migration, sem secret novo.
- Não criar registro A/AAAA para o slatec nem expor 64010 em
  `0.0.0.0`.

## Critério de pronto (evidência)

- Compose da VPS válido (YAML) com as duas portas localhost do
  frontend; script do túnel com `bash -n` limpo e lógica de ingress
  testada com config falso: cria/migra o ingress do slatec para
  64010 (inclusive vindo de 9400), idempotente, divergência aborta
  sem alterar.
- Pós-execução do bloco na VPS: `SLATEC_64010_OK` — porta 64010
  respondendo o app do técnico para o Host do slatec, 9400 e CRM
  público 200, rollback automático do compose se algo falhar.
- Depois de Carlos apontar a rota do Cloudflare para
  `http://127.0.0.1:64010`: `https://slatec.inovatitech.com.br/`
  abre o app do técnico (login do CRM), manifest com
  `start_url: "/"`, e `app.inovatitech.com.br` segue servindo a
  agenda. Se ainda abrir a agenda, a rota está em túnel cujo
  conector não roda nesta VPS — a porta sozinha não corrige isso;
  o hostname precisa estar no túnel cujo conector roda na VPS do CRM.
