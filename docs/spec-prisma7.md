# Spec — Prisma ORM 6.19.3 → 7.10.1

## Objetivo

Atualizar backend para Prisma ORM 7.10.1 exato, sem Prisma 8, sem migration de schema/dados e sem enfraquecer RLS, autenticação, permissões ou isolamento entre tenants.

## Escopo

- `prisma`, `@prisma/client`, `@prisma/adapter-pg` pinados em `7.10.1`; `pg` e `dotenv` pinados.
- Generator `prisma-client` com saída explícita e formato CommonJS compatível com NestJS atual.
- `backend/prisma.config.ts` com schema, migrations, seed e datasource; URL fora do schema.
- Driver adapter PostgreSQL em runtime, seed e teste de integração RLS; pool/timeout explícitos e equivalentes ao comportamento anterior.
- CLI Prisma presente na imagem final para `migrate deploy/status` resolver localmente, nunca baixar `latest` via `npx`.
- Quality gate usando CLI local pinado.
- Remover dependências Prisma não usadas dos workers.
- Imports do client gerado atualizados.

## Fora de escopo

- Prisma 8, mudança de models/migrations/dados, troca de regras de negócio, deploy e merge.

## Critérios de aceite e prova

1. Nenhum import `@prisma/client` de models/enums/client no código; somente runtime gerado pode depender do pacote.
2. `prisma validate`, `prisma generate`, typecheck e build de produção do backend passam.
3. Suíte backend completa passa, incluindo acesso negado (SUPPORT/VIEWER), auth/revogação/lockout e testes RLS estáticos.
4. Integração RLS real em PostgreSQL temporário: tenant A não lê/escreve tenant B, sem contexto não lê, papel restrito sem bypass; migrations aplicadas do zero como dono e DML re-concedido ao papel restrito.
5. Imagem Docker backend builda; dentro dela `prisma --version` é 7.10.1 e migrate status funciona contra banco temporário.
6. Nenhum `./node_modules/.bin/prisma` fora de container com CLI local; scripts operacionais usam binário local.
7. Quality Gate e secret scan do PR verdes.

## Segurança/RLS

API continua com `crm_app` restrito; migration continua como dono com re-grant mínimo. `withTenant`, extensão `$allOperations`, `set_config('app.tenant_id', ..., true)` e políticas existentes não mudam semanticamente. Erro de configuração não imprime DATABASE_URL.

## Rollback

Reverter o PR antes do deploy. Não há migration nova; após deploy, rollback é redeploy da imagem anterior, sem rollback de banco.
