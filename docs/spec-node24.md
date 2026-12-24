# Spec — Node.js 20 → 24

## Objetivo
Eliminar o aviso "Node.js 20 is deprecated" do CI e rodar build/runtime em Node 24 LTS.

## Escopo
- Dockerfiles (backend, frontend, workers): `node:20-alpine` → `node:24-alpine` em todos os stages.
- Workflows: actions na primeira major com runtime Node 24
  (checkout v5, setup-node v5, upload-artifact v6,
  docker/setup-buildx-action v4, docker/login-action v4) e
  `node-version: '24'` no quality-gate.
- `engines.node: ">=24"` na raiz, backend, frontend e workers.

## Fora de escopo
- `@types/node` segue `^22.13.10`: subir exige regenerar o
  `package-lock.json` (workspaces), senão `npm ci` quebra por dessincronia.
  Tipos defasados não afetam runtime; fazer junto da próxima regeneração do lock.
- Nenhuma dependência de runtime muda. `bcrypt@5.1.1` instala e roda em
  `node:24-alpine` (prebuild musl via node-pre-gyp) e foi validado em
  Node v24.22.1 local (hash `$2b$` gerado).

## Critérios de aceite / prova
1. Nenhuma referência a `node:20` / `node-version: '20'` no repo.
2. Quality Gate e Secret scan verdes no PR (npm ci + fase 1 em Node 24).
3. Pós-merge: build-images verde sem o aviso de deprecação e deploy normal;
   imagens api/frontend/workers sobem saudáveis (health 200).
