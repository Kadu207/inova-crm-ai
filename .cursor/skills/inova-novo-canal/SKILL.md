---
name: inova-novo-canal
description: Canal novo entra pelo Chatwoot e cai no CRM sem duplicar lead.
---

# Novo canal de atendimento

1. Caixa no Chatwoot, webhook com secret próprio da caixa.
2. n8n só orquestra HTTP assinado; regra de domínio fica na API.
3. Token de entrada restrito às rotas de entrada.
4. Teste real ponta a ponta: mensagem vira conversa e um único lead.
5. Conferir janela de quebra e mensagens reais perdidas.

Critério de pronto: especificação registrada, teste falhando antes e verde depois, evidência real (log/saída/produção), aprovação agrupada com o dono presente.
