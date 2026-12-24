# Spec 039 — Agentes de IA no CRM + Skills de desenvolvimento

## Objetivo

Agentes de IA funcionando no CRM após a construção: atendimento, comercial,
técnico e gestor. A IA sugere; o backend decide; o humano aprova.

## Regras (backend é a única fonte)

- Nenhum agente envia mensagem, define preço/desconto, aprova proposta/OS ou
  altera registro de negócio. Saída é sugestão persistida em `ai_suggestions`
  (tabela existente, RLS forçada) com `status=pending_approval`.
- Ação sugerida sai de allowlist por agente; fora dela, o backend recusa.
- Aprovar/recusar: só papel autorizado do agente, só de `pending_approval`,
  segunda decisão retorna 409. Aprovação marca `approved_for_human_execution`;
  não executa ação externa.
- Contexto com padrão de segredo (token/senha/chave) é recusado antes de
  qualquer processamento e nunca persistido.
- Isolamento por tenant: toda leitura/escrita filtrada por `tenantId` e sob
  RLS existente; corrida de outro tenant retorna 404.
- Auditoria: criação e decisão gravam `audit_logs` + evento de domínio.
- Sem provedor externo obrigatório: motor determinístico no backend funciona
  offline; provedor LLM futuro entra atrás da mesma política (ver runbook).

## Agentes

| Agente      | Papéis que executam/aprovam    | Ações permitidas                             |
| ----------- | ------------------------------ | -------------------------------------------- |
| atendimento | ADMIN, MANAGER, SALES, SUPPORT | draft_reply, suggest_schedule, handoff_human |
| comercial   | ADMIN, MANAGER, SALES          | draft_proposal_outline, suggest_followup     |
| tecnico     | ADMIN, MANAGER, SUPPORT        | suggest_checklist, draft_diagnosis           |
| gestor      | ADMIN, MANAGER                 | daily_summary, flag_stale_items              |

SUPER_ADMIN equivale a ADMIN. VIEWER não executa nem aprova.

## API

- `GET /api/v1/ai/agents` — catálogo conforme papel.
- `POST /api/v1/ai/agents/:agentId/run` — `{ context, conversationId? }`.
- `GET /api/v1/ai/agents/runs` — fila do tenant.
- `POST /api/v1/ai/agents/runs/:id/approve` e `/reject`.

## Skills de desenvolvimento

Playbooks em `.cursor/skills/inova-*`: deploy VPS, migration+RLS,
acesso negado, novo canal e agentes de IA — especificação, testes e
critério de pronto em cada uma, sem dependência de fornecedor.

## Critério de pronto / prova

- TDD: spec de serviço falhando antes, verde depois.
- Acesso negado direto no serviço (VIEWER, papel fora da matriz, outro tenant).
- Suíte backend, typecheck e build de produção verdes; frontend typecheck,
  testes e build verdes com a página `/agentes-ia`.
- Sem migration nova; rollback = reverter o PR.
