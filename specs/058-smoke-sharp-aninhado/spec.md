# Spec 058 — Smoke nativo aponta o sharp aninhado do backend

Data: 2026-12-25. Autorizada por Carlos. Commit companheiro na branch do
PR #62 (Dependabot lote 3, npm minor/patch). Sem merge e sem deploy nesta
etapa; merge só com Build verde e Carlos presente.

## Problema (provado localmente, head 9362b4ca41ba)

- O bump sobe o sharp do backend para 0.35.6, mas a raiz do lock mantém
  `node_modules/sharp@0.34.5` (dependência do Next). O npm aninha o sharp
  novo em `backend/node_modules/sharp`.
- O runner do `backend/Dockerfile` instala só o workspace do backend
  (`npm ci --workspace=@inova-crm/backend --omit=dev --ignore-scripts`),
  então o sharp da raiz não existe na imagem.
- O smoke roda da raiz (`/app`) com `require('sharp')` e falha com
  `MODULE_NOT_FOUND` — reproduzido localmente replicando a instalação
  exata do runner. É a causa do job "Build api + frontend" vermelho.
- O runtime do backend resolve `backend/node_modules/sharp` normalmente;
  o defeito é só do smoke, não do código em produção.

## Mudança

Só `backend/Dockerfile`, linha do smoke:

```dockerfile
node -e "require('bcrypt'); require('./backend/node_modules/sharp'); console.log('SMOKE_NATIVE_OK')"
```

Mais comentário explicando o aninhamento. Nada de regra de negócio,
permissão, migration ou dependência nova. O guard
`check-infra-hardening.mjs` exige `require('bcrypt')` + marcador
`SMOKE_NATIVE_OK` e continua compatível sem alteração.

## Critério de pronto

1. Correção validada localmente na instalação só-backend: smoke OK
   (já provado em 2026-12-25, relatório do lote 3).
2. CI do PR #62 verde nos três checks, incluindo "Build api + frontend"
   (prova também o `next build` com React 19.3.1 e o Alpine/musl).
3. Merge e deploy continuam decisões separadas, com Carlos presente.
