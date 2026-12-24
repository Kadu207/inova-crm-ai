---
name: inova-agentes-ia
description: IA sugere, backend decide, humano aprova.
---

# Agentes de IA com aprovação humana

1. Agente novo: spec com papéis, allowlist de ações e o que nunca faz.
2. Saída persistida como sugestão pendente; preço/desconto/envio recusados no backend.
3. Contexto com segredo recusado e nunca persistido.
4. Aprovação única, auditada, sem executar ação externa.
5. Testes de matriz, outro tenant e segunda decisão (409).

Critério de pronto: especificação registrada, teste falhando antes e verde depois, evidência real (log/saída/produção), aprovação agrupada com o dono presente.
