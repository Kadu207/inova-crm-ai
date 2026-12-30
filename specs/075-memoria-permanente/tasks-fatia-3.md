# Spec 075 — Fatia 3 — Tasks (busca semântica por embeddings)

> Método: SDD → TDD → EDD → Quality Gate PASS → Delivery. Commit na branch (sem
> push). **Sem migração no pipeline automático** e **sem alterar o fluxo de IA de
> produção**: a feature nasce **desligada** e degrada para busca textual (RNF-07).

## Objetivo da fatia

Dar à memória da IA **busca semântica** (recupera por significado, não só por
palavra): gerar embeddings do texto da memória, guardá-los e **reclassificar** os
resultados por similaridade de cosseno. Tudo atrás de uma **porta de embeddings**
que, quando não configurada, mantém exatamente a busca textual de hoje.

## Decisões (produção em risco → conservador)

- **Porta de embeddings** (`EmbeddingProvider`): `DisabledEmbeddingProvider` é o
  **default** (retorna `null`) → nada muda. `AiServicesEmbeddingProvider` (HTTP para
  `ai-services`) só ativa quando `AI_EMBEDDINGS_URL` está setado; falha/timeout →
  `null` (degrada para textual). Backend segue a fonte da regra; IA via HTTP.
- **Sem pgvector no pipeline**: a coluna `embedding` continua `jsonb` (array de
  floats). A reclassificação por cosseno roda **no backend** sobre um conjunto
  candidato limitado por tenant/escopo. pgvector/ANN fica como **otimização de
  escala opcional** (SQL pronto no apêndice; aplicar no ambiente do Carlos só quando
  o volume exigir — não altera o contrato nem quebra deploy).
- **Armazenamento**: no `upsert`, se a porta estiver ativa, calcula o embedding do
  `title+content` (sanitizado) e grava em `embedding` + `embeddingModel`. Se a porta
  devolve `null`, mantém o que havia (não zera).
- **Recuperação**: com `q` e porta ativa, busca um pool ACTIVE por tenant/escopo
  (teto `AI_MEMORY_SEMANTIC_POOL`, default 200) e ordena por cosseno × importância ×
  recência. Sem porta/sem embedding → caminho textual atual, intacto.

## Contrato esperado de `ai-services` (a ligar no ambiente do Carlos)

`POST /v1/embeddings` (bearer AI token), corpo `{ "tenant_id": "...", "input": "texto" }`,
resposta `{ "embedding": number[], "model": "nome-do-modelo" }`. Enquanto o endpoint
real (modelo de verdade) não existe, a porta fica desligada e a busca é textual.

## Tarefas

- [x] **T1 — Porta de embeddings.** Interface + token DI; `DisabledEmbeddingProvider`
      (default) e `AiServicesEmbeddingProvider` (HTTP, timeout, degrada para `null`).
- [x] **T2 — Utilidades vetoriais.** `cosineSimilarity`, `toVector` (parse do jsonb) e
      `rerankBySimilarity` (puras, testáveis; empate por importância/recência).
- [x] **T3 — Armazenamento no upsert.** Grava embedding quando a porta está ativa;
      não regride quando a porta falha.
- [x] **T4 — Reclassificação semântica.** `searchItems` ganha o caminho semântico
      (pool + cosseno) atrás de `provider.isEnabled && q`; caso contrário, textual.
- [x] **T5 — Fiação.** `AiMemoryModule` provê `EMBEDDING_PROVIDER` por fábrica
      (config → disabled/ai-services) e injeta no `AiMemoryService` (opcional).
- [x] **T6 — Testes (TDD).** cosseno/rerank, provider HTTP (mock de `fetch`, degradação),
      upsert grava embedding, caminho semântico ordena por similaridade e **fallback**
      textual quando a porta está desligada.

## Aceite da Fatia 3

- [ ] Com a porta **desligada** (default), comportamento idêntico ao da Fatia 1/2
      (busca textual) — nenhuma regressão.
- [ ] Com a porta ligada (fake nos testes), `upsert` grava embedding e a busca com `q`
      reordena por similaridade de cosseno; falha da porta degrada para textual.
- [ ] `tsc`, `eslint`, `prettier`, `jest` do módulo verdes; Quality Gate PASS.
- [ ] **Honestidade EDD:** qualidade **semântica real** depende de um modelo de
      embeddings em `ai-services`, habilitado no ambiente do Carlos/CI; aqui validam-se
      o consumidor, a degradação e a reclassificação (com provider fake/mocks).

## Fora desta fatia (planejado)

- Endpoint `/v1/embeddings` com modelo real em `ai-services` e `AI_EMBEDDINGS_URL`
  apontando para ele (ambiente do Carlos).
- pgvector/ANN como índice (apêndice com SQL pronto) para grandes volumes.
- Fatia 4: injeção do contexto de memória nas chamadas de IA (suggest-reply/summarize/
  next-step) usando `GET /ai-memory/context`.
