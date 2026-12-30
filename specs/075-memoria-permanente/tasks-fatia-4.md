# Spec 075 — Fatia 4 (tarefas): injeção do contexto de memória na IA

Escopo: **commit na branch, sem push**. Método: SDD + TDD + EDD. Backend é a fonte da
regra; nada muda em `ai-services`; sem migração nova.

## Objetivo

Fechar a Frente A: o fluxo de IA do CRM **recupera** memória relevante e a usa como
contexto. Como o motor de sugestão é determinístico e vive no backend
(`AiAgentsService`, Spec 039), a injeção acontece ali — não num hop HTTP inexistente.

## Decisões de arquitetura

1. **Injeção no `AiAgentsService`.** Antes de persistir o run, busca top-K de memória
   via `AiMemoryService.context` (reaproveita FTS da Fatia 1 e a semântica da Fatia 3).
2. **Escopos que o run conhece.** TENANT (sempre) + CONVERSATION (quando há
   `conversationId`). O texto do run vira `q` para priorizar. Teto
   `AI_AGENT_MEMORY_LIMIT` (default 5), itens mesclados e deduplicados por `id`,
   ordenados por importância.
3. **Não poluir o rascunho enviável.** A memória **não** entra no `content` (as guardas
   `SECRET_PATTERN`/`PRICE_PATTERN` continuam cobrindo só o rascunho). Ela é anexada
   como contexto estruturado: `memory[]` no `AgentRunResult` e `metadata.memoryContext`
   na sugestão (`{ id, scope, kind, title, importance }`, sem conteúdo cru).
4. **Degradação honesta.** Sem `AiMemoryService` injetado, erro na busca, ou memória
   vazia → run idêntico ao de hoje (lista vazia). Dependência `@Optional()`.
5. **Idempotência intacta.** A memória não entra no _fingerprint_ (`{agentId, input}`).
   No replay, `toResult` reconstrói `memory` a partir de `metadata.memoryContext`.

## Tarefas

- [ ] `AiAgentsModule` importa `AiMemoryModule`.
- [ ] `AiAgentsService`: dep `@Optional()` de `AiMemoryService`; tipo
      `AgentMemoryContextItem = { id; scope; kind; title; importance }`; campo opcional
      `memory?: AgentMemoryContextItem[]` em `AgentRunResult`.
- [ ] `gatherMemory(tenantId, input, userId)`: monta escopos (TENANT + CONVERSATION),
      chama `context` por escopo com `q = input.context`, mescla/dedup/ordena/corta,
      mapeia para o tipo compacto; **try/catch** por escopo → degrada para `[]`.
- [ ] `runIdempotent`: chama `gatherMemory` antes do `executeCreate`; grava
      `memoryContext` no `metadata`; devolve `memory` no resultado.
- [ ] `toResult`: lê `metadata.memoryContext` e expõe como `memory` (replay consistente).
- [ ] Env `AI_AGENT_MEMORY_LIMIT` (default 5) documentado na doc da feature (mesmo
      padrão das vars das fatias 2–3, que são opcionais com default e off por desenho).

## Testes (TDD)

- [ ] Run **sem** `AiMemoryService` → funciona igual, `memory` vazio/ausente (compat).
- [ ] Run **com** memória: `context` chamado nos escopos certos (TENANT; +CONVERSATION
      com `conversationId`), `q` = texto do run; `memory[]` no resultado e
      `metadata.memoryContext` gravado.
- [ ] Memória **não** entra no `content` (guarda de preço não quebra mesmo com memória
      contendo `R$`); rascunho permanece limpo.
- [ ] Busca de memória que **lança** → run segue, `memory` vazio (degradação).
- [ ] `replay` reconstrói `memory` de `metadata.memoryContext`.

## Fora do escopo (ambiente do Carlos / próximas fatias)

- Escopos CONTACT/LEAD/COMPANY no run dependem de o input carregar esses ids — fiação
  futura quando o run os receber.
- Consumo por um LLM real em `ai-services` via `GET /ai-memory/context` (contrato já
  existe desde a Fatia 1); é aditivo e não muda a injeção de hoje.
- push/PR/deploy.

## Honestidade (EDD)

Valida-se recuperar + anexar + degradar. **Não** se afirma que a IA raciocina sobre a
memória: o motor é determinístico e a memória é recuperada e **exibida** ao humano que
aprova. O raciocínio por LLM real é trabalho do ambiente do Carlos quando `ai-services`
tiver o modelo.
