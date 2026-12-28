# Spec 069 — Upgrade do n8n etapa 2 de 3: 1.123.112 → 2.50.20

Data: 2026-12-27. Base: main `2bcd8207c20f8f4ddb0eb3a65a352ec56f898119`.
Decisão de Carlos em 2026-12-27: fazer o upgrade. Merge deste PR e execução
do bloco de upgrade só com aprovação dele, presente.

## Onde estamos (contexto provado)

- Produção: api/frontend `2bcd8207c20f`, workers `29af3a1b31e5`,
  n8n + n8n-worker em `1.123.112`, queue mode (Redis), banco `n8n_crm`
  dono `n8n_app`, volume `n8n_data:/home/node/.n8n` nos dois serviços.
- `.env` da VPS com `N8N_IMAGE=n8nio/n8n:1.123.112` pinada; o compose da
  main tem default `${N8N_IMAGE:-n8nio/n8n:1.123.112}` nos serviços `n8n`
  e `n8n-worker` (2 linhas, é o que este PR muda).
- Workflows: 9 no total, 4 ativos (Lead, Sync, SLA, LGPD), Header Auth
  sem `$env`; `N8N_BLOCK_ENV_ACCESS_IN_NODE=true`,
  `CHATWOOT_HMAC_REQUIRED=true`, `IDEMPOTENCY_REQUIRE_KEY=true`.
- Migration Report rodado na 1.123.112: 9/9 workflows compatíveis com a
  v2; 8 itens de instância conhecidos (tratados na tabela abaixo).
- Etapa 1 (spec 064, local): 1.70.1 → 1.123.112, concluída e provada.
  Esta é a **etapa 2 de 3**. Etapa 3 (3.x, hoje 3.7.6) terá spec própria;
  sem salto direto 1.x → 3.x.
- Pesquisa de 2026-12-27: 2.50.20 é o topo da linha 2.x em manutenção
  (24/12/2026); suporte à 1.x termina em 31/01/2027. Ficar na 1.123.112
  depois disso é rodar sem correção de segurança — é o motivo do upgrade
  agora, com calma e rollback, e não na véspera do fim do suporte.

## Breaking changes da 2.0 × impacto real nosso

Workflows versionados no repo (`n8n/workflows/`, lidos nesta spec):
`lead-inbound.json` e `sync-conversation.json` = Webhook + Code (JS,
"Parse Chatwoot Body") + Set + HTTP Request + Respond to Webhook;
`opportunity-sla-check.json` e `lgpd-purge.json` = Schedule Trigger +
HTTP Request. Nenhum `$env`, nenhum `require(`, nenhum Python nos 4 JSONs.
Busca no repo: 0 ocorrências de `executeCommand`, `localFileTrigger`,
`readWriteFile`, `QUEUE_WORKER_MAX_STALLED_COUNT` e `N8N_RUNNERS`.
Ressalva honesta: produção tem 9 workflows (5 inativos antigos) e os 4
ativos podem divergir dos JSONs do repo; quem cobre os 9 é o Migration
Report (9/9 compatíveis), não esta leitura. O bloco de upgrade confere a
contagem 9|4 antes e depois; divergência para o bloco.

| Breaking 2.0 | Nossa situação | Impacto / ação |
|---|---|---|
| `N8N_BLOCK_ENV_ACCESS_IN_NODE` default `true` | Já `true` no `.env` e default `true` no compose; workflows sem `$env` (Header Auth) | Nenhum. Manter explícito; não depender do default novo |
| ExecuteCommand / LocalFileTrigger desligados por padrão | Nenhum workflow usa (0 no repo; Migration Report 9/9) | Nenhum. Não religar: desligado é o estado seguro |
| Acesso a arquivos restrito (`~/.n8n-files`) | Sem nós de arquivo; sem binary data em disco nos workflows (HTTP/JSON) | Nenhum esperado. Não criar volume novo sem necessidade provada |
| Task runners como padrão (JS interno; Python exige runner externo) | Code node JS existe (Lead/Sync, parse do corpo do Chatwoot); Python não é usado | **Ponto de atenção real**: o Code JS passa a rodar no task runner interno. `NODE_FUNCTION_ALLOW_BUILTIN=crypto` segue no compose, mas o código atual não usa `require`/crypto. Prova obrigatória no reteste: execução de teste do Lead/Sync verde. Runner externo fica fora de escopo salvo falha provada |
| Publish vs. active (publicar ≠ ativar; edição exige publish) | 4 workflows ativos hoje no modelo antigo | **Ponto de atenção real**: após o upgrade, conferir os 4 como publicados/ativos e os webhooks respondendo; edição futura só vale após publish. Reteste manual cobre |
| OAuth callback exige autenticação | Sem credencial OAuth nos workflows (Header Auth) | Nenhum |
| MySQL removido | Banco é Postgres (`n8n_crm`, dono `n8n_app`) | Nenhum |
| `QUEUE_WORKER_MAX_STALLED_COUNT` removido | Variável ausente do compose e do repo | Nenhum. Bloco confere ausência no `.env`/ambiente; se existir na VPS, remover antes (variável desconhecida não pode travar o boot sem diagnóstico) |
| Settings com permissão 0600 | Volume `n8n_data` compartilhado n8n/worker, dono node | Baixo: backup tar e restore preservam dono/modo; bloco prova boot dos dois serviços no mesmo volume. Não afrouxar permissão para "resolver" boot |
| Binary data filesystem/database | Sem env de binary data no compose; workflows sem binary data | Nenhum esperado. Não mudar modo nesta etapa; se a 2.50.20 exigir escolha explícita no boot, o bloco para e reporta em vez de chutar valor |

## Escopo

Deste PR (somente 2 arquivos):

1. `specs/069-n8n-upgrade-2-50-20/spec.md` (esta spec).
2. `infrastructure/docker-compose.yml`: default da imagem do n8n de
   `1.123.112` para `2.50.20` nas **2 linhas** (`n8n` e `n8n-worker`):
   `${N8N_IMAGE:-n8nio/n8n:2.50.20}`. Nenhuma outra linha, nenhum outro
   arquivo, nenhum secret, nenhuma variável nova.

Do upgrade em si (bloco separado, executado por Carlos na VPS, fora
deste PR): trocar o pin do `.env` para `N8N_IMAGE=n8nio/n8n:2.50.20`,
recriar só `n8n` + `n8n-worker` (base + overlay `docker-compose.vps.yml`,
`--profile apps`, `--no-deps`, imagens CI explícitas, pela regra
permanente de recriação na VPS), com backup, provas e rollback abaixo.

Fora de escopo: etapa 3 (3.x); task runner externo (só com necessidade
provada por falha real do runner interno); mudar workflows, credenciais
ou nós; religar ExecuteCommand/LocalFileTrigger; trocar modo de binary
data; limpeza do backup/imagem antiga (decisão registrada depois);
qualquer merge sem aprovação de Carlos.

## Ordem segura (obrigatória)

1. **Primeiro o bloco de upgrade na VPS**: backup → pin do `.env` para
   2.50.20 → recria só n8n/n8n-worker → provas → reteste manual.
   Nesse momento o default do compose ainda é 1.123.112, e é o pin do
   `.env` que manda — produção sobe na 2.50.20 de forma planejada, com
   janela, backup e rollback armados.
2. **Só depois, com o upgrade provado, merge deste PR** (aprovação de
   Carlos), alinhando o default do compose ao que já roda. O próximo
   deploy que sincronizar o compose para a VPS não muda nada em
   produção (pin do `.env` e default passam a concordar), e um clone
   novo nasce na 2.50.20 em vez de nascer na 1.x sem suporte.

Por que não inverter: se este PR mergear antes do upgrade, produção
continua protegida **enquanto o pin `N8N_IMAGE=...1.123.112` existir no
`.env`** — mas se esse pin sumir ou for removido antes do upgrade
provado (edição manual, `.env` recriado, restore antigo), a próxima
recriação sobe a 2.50.20 pelo default novo **sem janela, sem backup
fresco, sem gate de execução parada e sem reteste** — ou seja, um
upgrade de major acidental, com migration de banco, fora do desenho.
Default novo não pode ser o gatilho do upgrade; o gatilho é o bloco,
com Carlos presente. Por isso: upgrade provado primeiro, merge depois.

## Backup e rollback (bloco de upgrade)

Mesmo desenho provado na etapa 1 (spec 064), adaptado aos valores novos:

- Preflight fail-closed, sem alterar nada: containers healthy, imagem e
  versão 1.123.112 nos dois serviços, pin do `.env` exatamente 1x no
  formato canônico, flags BLOCK_ENV/HMAC/REQUIRE_KEY `true`, dono do
  banco `n8n_crm` = `n8n_app`, contagem de workflows 9|4 como baseline,
  disco livre, render do compose (base+overlay) listando a imagem
  esperada antes e depois da edição do pin.
- Gate manual (Carlos, com print): 4 workflows Active, nenhuma execução
  rodando, horário de baixo movimento. Janela de indisponibilidade dos
  webhooks enquanto n8n/worker param; lead/sync que chegar na janela
  pode falhar do lado do Chatwoot (retry não provado) — janela curta e
  avisada.
- Pull da `n8nio/n8n:2.50.20` **antes** de parar; versão da imagem
  baixada provada sem rede (`--version`) e presença do `wget` que o
  healthcheck do compose usa — se a imagem 2.x não tiver `wget`, o
  healthcheck reprova mesmo com o n8n de pé, e isso tem que aparecer
  no preflight, não no meio da janela.
- Backup em `backups/n8n-upgrade-2.50.20-<carimbo>-<pid>` (pasta 700,
  arquivos 600): `.env`, compose base+overlay, `pg_dump -Fc` só do
  banco `n8n_crm` (senha do ambiente do próprio container postgres,
  nunca impressa; dump provado por `pg_restore --list` contendo
  `workflow_entity`), tar do volume `n8n_data` com os serviços parados
  (preservando dono/modo, settings 0600 inclusive), `SHA256SUMS`
  gravado e verificado.
- Persistência: `N8N_IMAGE=n8nio/n8n:2.50.20` no `.env`, exatamente 1x,
  escrita atômica modo 600, demais linhas preservadas.
- Subida só de `n8n` + `n8n-worker`; health em até 240 s (migration de
  major inclusa); worker estável (rodando, RestartCount/StartedAt
  iguais em janela de 20 s); provas finais: versão/imagem/BLOCK_ENV/
  usuário nos dois containers, HMAC e REQUIRE_KEY `true` na api,
  workflows 9|4 iguais ao baseline e os 4 publicados/ativos, públicos
  respondendo (CRM, n8n, slatec), sonda cron sem token 401/403,
  marcador `N8N_UPGRADE_2_50_20_OK`.
- Redis/fila, Postgres do CRM, api, frontend, workers, slatec e app
  (outro projeto) não são tocados. `N8N_ENCRYPTION_KEY` não muda (mesmo
  `.env`); credenciais Header Auth seguem legíveis — prova é o reteste
  Lead/Sync, não a suposição.

Rollback automático, em dois níveis (igual à etapa 1):

- Falha antes de parar: nada alterado, produção segue em 1.123.112.
- Falha depois de parar e antes de a 2.50.20 subir: restaura o `.env`
  do backup e sobe a 1.123.112; banco e volume intactos.
- Falha depois de a 2.50.20 subir (boot/migration/provas): para os
  serviços, recria **somente** o banco `n8n_crm` (nome fixo no código,
  dono `n8n_app`, nunca o banco do CRM), `pg_restore` do dump, esvazia
  e restaura o volume do tar, restaura o `.env`, sobe a 1.123.112 e
  prova healthy + versão + 9|4 (`ROLLBACK_OK`). A migration da 2.0 não
  tem downgrade: voltar é restore, e execuções criadas pela 2.50.20 na
  janela de falha se perdem — aceito, janela curta e gate sem execução
  rodando.
- Rollback que falha imprime `ROLLBACK_FALHOU` com o caminho do backup
  e para; não tenta de novo sozinho.

## Idempotência

- Bloco: rodar de novo após o sucesso detecta 2.50.20 nos dois
  containers e no `.env` e faz só as provas (mesmo marcador); rodar de
  novo após rollback repete o upgrade com backup novo; estado misto
  (um container no alvo, pin divergente, contagem ≠ baseline) para sem
  alterar, para diagnóstico. Interrupção no meio da janela pode deixar
  os serviços parados: não rodar de novo sem colar a saída e conferir.
- Este PR: aplicar de novo não duplica nada — o default já estará em
  2.50.20 nas 2 linhas; diff continua sendo só essas 2 linhas + spec.
- Nenhuma criação sensível nova (sem workflow, credencial ou registro
  novo); a repetição do reteste Lead/Sync segue protegida pela
  idempotência do backend (spec 061, `REQUIRE_KEY=true`).

## Critério de pronto

1. Marcador `N8N_UPGRADE_2_50_20_OK` na saída do bloco, com as provas
   acima (versão 2.50.20 nos dois serviços, 9|4, flags `true`,
   públicos, sonda cron 401/403).
2. **Reteste manual de Carlos, com print** — sem ele a etapa não fecha:
   4 workflows publicados/ativos na UI 2.x; lead e sync pelo widget do
   Chatwoot chegando sem duplicar (prova Code JS no task runner +
   Header Auth + HMAC de ponta a ponta); crons SLA e LGPD em execução
   de teste verdes; login no n8n normal.
3. Só então merge deste PR com aprovação de Carlos, CI verde
   (Quality Gate, Build, Secret scan), e conferência de que o próximo
   deploy não altera a imagem do n8n (pin e default concordando).
4. Backup e imagem 1.123.112 preservados até decisão registrada de
   limpeza. Etapa 3 (3.x) só com spec própria, depois desta fechada.

## Riscos

- **Migration de major irreversível sem restore**: mitigado por dump +
  tar provados antes de parar e rollback completo; risco residual é a
  janela de falha perder execuções novas (aceito e registrado acima).
- **Publish vs. active**: workflow que parecer ativo mas não publicado
  pode não disparar webhook/cron; mitigado pela conferência 9|4 +
  reteste manual dos 4 antes de fechar a etapa.
- **Code JS no task runner interno**: comportamento/latência podem
  mudar; código atual é parse simples sem `require`. Se falhar no
  reteste, runner externo vira decisão nova com spec própria — não
  improviso dentro da janela.
- **Healthcheck `wget` na imagem 2.x**: provado no preflight com a
  imagem baixada, antes de parar qualquer serviço.
- **Fila Redis com job antigo**: gate sem execução rodando; worker novo
  não pega job da 1.x no meio. Job agendado (SLA/LGPD) que cair na
  janela roda no próximo ciclo — sem duplicar, pela idempotência do
  backend.
- **Settings 0600 / dono do volume**: restore preserva dono/modo; boot
  dos dois serviços no mesmo volume é prova do bloco. Não afrouxar
  permissão como atalho.
- **Pin do `.env` removido antes da hora**: é o risco que a ordem
  segura elimina — merge do default novo só depois do upgrade provado.
- **Suporte da 1.x até 31/01/2027**: adiar a etapa 2 para depois disso
  deixa a instância sem correção de segurança; executar sem janela/
  backup troca esse risco por um maior. O desenho acima evita os dois.
