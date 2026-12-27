# Spec 066 — Scripts antigos: fim do REASSIGN OWNED + ignore Dependabot class-validator >=0.15

Data: 2026-12-27. Base: main `5e4aafe24f72` (produção `29af3a1b31e5`).

## Problema (evidência)

1. `infrastructure/scripts/setup-n8n-db-role.sh` transferia a posse dos
   objetos de `n8n_crm` com `REASSIGN OWNED BY "<dono>" TO "<n8n_app>"`.
   O dono é o superuser bootstrap do cluster (`inova`), dono também dos
   objetos do catálogo: o comando sempre falha (provado na separação de
   senhas de 2026-12-26, 2ª falha do bloco). Quem rodar o script do repo
   numa VPS nova/resetada para no meio — papel criado e banco transferido,
   objetos não — e precisa improvisar a transferência na mão.
   Busca no repo (2026-12-27): é o único `REASSIGN` do repositório;
   `DROP OWNED` não existe em nenhum arquivo.
2. O Dependabot (spec 052, grupo npm minor/patch) já subiu
   `class-validator` para 0.15.1 (PR #62): peer incompatível com o Nest 10
   aninhou o pacote em `backend/node_modules`, o `ValidationPipe` não achou
   o pacote a partir da raiz e o deploy de `1abfbb576531` caiu com rollback
   (2026-12-26). O PR #75 voltou para `^0.14.4`, mas nada impede o
   Dependabot de propor 0.15.x de novo na próxima rodada semanal.

## Escopo

1. `setup-n8n-db-role.sh`: trocar o `REASSIGN OWNED` por transferência
   objeto a objeto dentro de `n8n_crm`, num único `DO` (atômico):
   schemas, tabelas/particionadas, views, views materializadas, foreign
   tables, sequences (depois das tabelas — sequence de identidade/`OWNED BY`
   acompanha a tabela e não é transferida duas vezes), tipos/domínios/enums,
   funções/procedures/aggregates, large objects e publications do dono,
   sempre fora de `pg_catalog`/`information_schema`/`pg_toast`/temp e fora
   de membros de extensão (extensão, membros e event triggers ficam com o
   dono — owner de event trigger precisa ser superuser, provado em PG 16). Ao final, contagem de verificação: se sobrar objeto do dono
   nas classes transferidas, o script aborta (fail-closed) em vez de
   declarar `N8N_DB_ROLE_OK`. Repetir o script é no-op na transferência
   (idempotente: nada mais pertence ao dono). Identificadores
   (`POSTGRES_USER`/`N8N_DB_USER`/`N8N_DB`) validados por regex e senha com
   aspas simples recusada antes de qualquer SQL (interpolação existente).
2. `.github/dependabot.yml`: no update npm, `ignore` de `class-validator`
   somente para `versions: [">=0.15.0"]` — patch 0.14.x continua sendo
   proposto. Remover o ignore faz parte da spec futura do Nest compatível
   (Nest 12 está segurado, PR #66 do Dependabot sem merge).
3. Guarda permanente em `check-infra-hardening.mjs` (já roda no Quality
   Gate de todo PR): proíbe `REASSIGN OWNED`/`DROP OWNED` executável em
   `infrastructure/scripts/*.sh|*.ps1` (comentário pode citar), exige os
   marcadores da transferência objeto a objeto + verificação no script do
   n8n, exige o ignore `>=0.15.0` do `class-validator` no bloco npm do
   Dependabot (sem bloquear 0.14) e exige `class-validator` em `0.14.x`
   no `backend/package.json` enquanto o Nest for o 10.
4. `docs/infra-hardening-052.md`: registrar o mecanismo novo no passo do
   usuário do n8n.

Fora de escopo: rodar o script em produção (posse já transferida e provada
em 2026-12-26; este PR só corrige a origem), outras classes de objeto
(collations, operators, casts, text search, FDW/servers — o banco do n8n
não as usa; se um dia usar, a verificação não as cobre e a spec deve ser
ampliada), default privileges do dono, upgrade do Nest/class-validator.

## Critério de pronto / prova

- TDD da guarda: guarda nova reprova na árvore da main (REASSIGN presente,
  ignore ausente) e aprova depois da correção; controles positivo/negativo
  (reintroduzir `REASSIGN OWNED` executável reprova; citar em comentário
  não reprova; ignore `>=0.14` reprova).
- `bash -n` no script; SQL do `DO` conferido por parser PostgreSQL real
  (pglast, incluindo corpo PL/pgSQL) e executado contra PostgreSQL 16.2
  real (mesma major do default `postgres:16-alpine` do compose), com o
  dono sendo o bootstrap: `REASSIGN OWNED BY postgres` reproduziu a falha
  (`cannot reassign ownership of objects owned by role postgres because
  they are required by the database system`); a transferência nova moveu
  tabela com identity, tabela com `serial`, sequence avulsa, view,
  materialized view, enum, domínio, tipo composto, função, procedure,
  aggregate, range/multirange, publication, schema extra, large object e
  o banco; event trigger do dono permaneceu com o dono (superuser); membro de extensão
  (extensão dummy) ficou com o dono sem quebrar a verificação; segunda
  execução foi no-op (idempotente) e `n8n_app` inseriu/leu como dono.
  Revisão adversarial em duas passadas (ordem tabela→sequence, membros de
  extensão, schemas de sistema, idempotência, fail-closed). Primeira
  execução na VPS continua exigindo backup + n8n parado, como o próprio
  script exige — este PR não a executa.
- YAML do Dependabot válido e diff restrito aos arquivos do escopo.
- CI do PR verde (Quality Gate com a guarda, Build, Secret scan).
- Merge e qualquer execução na VPS só com aprovação de Carlos.
