# Spec 060 — class-validator volta a hoistar na raiz (ValidationPipe no bootstrap)

## Causa provada (deploy falho `1abfbb576531`, produção anterior `a50498e46bb0`)

- `backend/package.json` subiu `class-validator` para `^0.15.1` (lote Dependabot).
- `@nestjs/mapped-types@2.0.6` (na raiz, transitivo do `@nestjs/swagger`) declara
  peer opcional `class-validator: ^0.13.0 || ^0.14.0`. Como `0.15.1` não satisfaz,
  o npm aninhou o pacote em `backend/node_modules/class-validator` e **não**
  colocou cópia em `node_modules/class-validator` (raiz).
- `@nestjs/common@10.4.22` fica na raiz e carrega `class-validator` como peer
  opcional resolvendo a partir da própria localização (raiz) — não enxerga
  `backend/node_modules`. `new ValidationPipe(...)` em `backend/src/main.ts:53`
  então chama `process.exit(1)` no bootstrap: API não sobe.
- Reprodução local (lockfile real, instalação estilo runner em `/tmp/inv62/repro`):
  `node_modules/class-validator` ausente, `backend/node_modules/class-validator`
  presente; `new ValidationPipe({whitelist:true})` a partir de `backend/`
  imprime `ERROR [PackageLoader] The "class-validator" package is missing...`
  e sai com **exit 1**.

## Escopo

1. `backend/package.json`: `class-validator` volta para `^0.14.4` (versão da
   produção `a50498e`), que satisfaz o peer do `@nestjs/mapped-types`.
2. `package-lock.json` regenerado só o necessário: **uma única** cópia
   `node_modules/class-validator@0.14.4` na raiz, **sem**
   `backend/node_modules/class-validator`. Atenção: `npm install
   --package-lock-only` simples manteve a entrada aninhada `0.15.1` e só
   adicionou a da raiz `0.14.4` (instância dupla: decorators dos DTOs
   registram na cópia do backend, `validate()` do Nest roda na da raiz —
   validação quebrada em silêncio) e ainda removeu campos `libc` de entradas
   `@img/*` (churn de versão de npm). Lock assim **não** está pronto: precisa
   deduplicar (ex.: instalar a versão no workspace e conferir o diff) e o diff
   final tem que ser só class-validator (+ seu range no `backend` do lock).
3. Guard permanente no `backend/Dockerfile` (runner): smoke que instancia
   `ValidationPipe` via `require('@nestjs/common')` (resolução normal, sem
   caminho aninhado) e exige que `class-validator`, `class-transformer`, `@nestjs/common` e
   `@nestjs/core`
   resolvam para o **mesmo caminho** vistos da raiz e de `backend/`
   (`createRequire(.../backend/package.json)`). Build falha no CI, nunca em
   produção. Imprime `SMOKE_VALIDATION_PIPE_OK`.
4. Fora de escopo: subir Nest/mapped-types para aceitar class-validator 0.15
   (spec própria, com teste de validação ponta a ponta); qualquer merge/deploy
   sem aprovação de Carlos.

## Varredura de pares aninhados (lock `1abfbb576531`)

Instalação do runner (`--workspace=@inova-crm/backend --omit=dev`): os únicos
aninhados em `backend/node_modules` são `sharp`/`@img/*`, `dotenv@18.0.10` e
`class-validator@0.15.1`.

- `class-transformer@0.5.1`: cópia única na raiz; peers de `@nestjs/common`,
  `@nestjs/mapped-types` (`^0.4.0 || ^0.5.0`) e `@nestjs/swagger` satisfeitos.
  OK — e entra no guard de instância única mesmo assim.
- `dotenv`: backend resolve o aninhado `18.0.10` (dependência direta dele);
  `@nestjs/config` tem `dotenv@16.4.5` como dependência própria resolvida na
  raiz. Sem peer, sem registro compartilhado: OK.
- `sharp@0.35.6` aninhado (raiz tem `0.34.5` do Next, ausente no runner):
  já tratado na spec 058, smoke aponta o aninhado. OK.
- Demais aninhados do lock completo são dev/frontend ou dependências
  resolvidas pelo próprio pai (ex.: `js-yaml` sob `@nestjs/swagger`,
  `debug`/`ms` sob `body-parser`/`express`); peers para nomes aninhados
  (`typescript`, `rxjs`, `ajv`, `postcss`, `jiti`, `picomatch`, `chokidar`)
  são de ferramentas dev/frontend com cópia na raiz, fora do runner.

## Critério de pronto

- [x] Lock final: só `node_modules/class-validator@0.14.4`; nenhuma entrada
      `backend/node_modules/class-validator`; diff sem churn estranho
      (sem remoção de `libc` etc.).
- [x] Instalação estilo runner limpa
      (`npm ci --workspace=@inova-crm/backend --include-workspace-root=false
      --omit=dev --ignore-scripts`): `node_modules/class-validator` presente,
      `backend/node_modules/class-validator` ausente.
- [x] Teste que falha antes / passa depois, a partir de `backend/`:
      `node -e "const {ValidationPipe}=require('@nestjs/common');
      new ValidationPipe({whitelist:true}); console.log('VALIDATION_PIPE_OK')"`
      — antes: exit 1 (`PackageLoader ... missing`); depois: exit 0 + OK.
- [x] Comando do smoke do Dockerfile executado nessa instalação: exit 0,
      `SMOKE_NATIVE_OK` + `SMOKE_VALIDATION_PIPE_OK`; e, como controle
      negativo, o mesmo smoke contra a instalação antiga (0.15.1 aninhado)
      falha.
- [ ] CI verde no PR (build da imagem roda o smoke) e aprovação de Carlos
      antes de merge e de novo deploy (idempotente, pós-rollback).

## Evidência da prova "depois" (2026-12-26, aprovação de Carlos)

- Lock final montado a partir do lock da main `1abfbb576531` sem churn:
  diff de 49 linhas = range `^0.15.1`→`^0.14.4` no `backend`, remoção de
  `backend/node_modules/class-validator@0.15.1` e adição de
  `node_modules/class-validator@0.14.4` (resolved/integrity do registry).
  `npm install --package-lock-only` local (npm 10.9.4) não alterou a entrada
  do class-validator; só removeria campos `libc` de `@img/*` (churn de
  versão de npm), por isso esses campos foram preservados do lock da main.
- `npm ci --workspace=@inova-crm/backend --include-workspace-root=false
  --omit=dev --ignore-scripts` limpo: `node_modules/class-validator@0.14.4`
  presente, `backend/node_modules/class-validator` ausente.
- Smoke exato do Dockerfile nessa instalação (+ `npm rebuild bcrypt`, como
  no runner): `SMOKE_NATIVE_OK` + `SMOKE_VALIDATION_PIPE_OK`, exit 0.
  `new ValidationPipe` a partir de `backend/`: `VALIDATION_PIPE_OK`, exit 0.
- Controle negativo com lock/manifest antigos (0.15.1 aninhado), mesmo
  `npm ci` estilo runner e mesmo smoke: exit 1,
  `ERROR [PackageLoader] The "class-validator" package is missing...`.
- Aninhados restantes em `backend/node_modules` no lock final: só
  `sharp`/`@img/*` (spec 058) e `dotenv` (sem peer/registro compartilhado);
  `class-transformer` cópia única na raiz e também no guard.

## Riscos

- Lock com instância dupla passa no `ValidationPipe` mas quebra a validação
  dos DTOs em silêncio — por isso o guard compara caminhos, não só instancia.
- Voltar para `0.14.4` é a versão já provada em produção (`a50498e`); risco
  baixo. Re-subir para 0.15 exige mapped-types/Nest compatível antes.
- Regenerar lock com npm de versão diferente gera churn (`libc`); conferir
  o diff inteiro antes do PR.
