# Plano técnico — 038-app-tecnico

**Status:** layout híbrido aprovado por Carlos em 2026-12-24 (spec §6.5); etapa 1 implementada em PR draft empilhado. Sem merge, sem deploy.
**Base verificada:** `main` em `9a8feba69eea556167f7bee9e046e0126fb9a225` (2026-12-24): agenda em `backend/src/calendar/`, rota `frontend/app/(crm)/agenda`, público em `frontend/app/agendar`, papéis em `backend/src/identity/roles.ts`, notificador em `backend/src/calendar/telegram-booking-notifier.ts`.

## Arquitetura

- **Uma API, um banco, um tenant.** O app é uma PWA (Next.js, mesmo frontend ou app separado no monorepo — decisão no PR da etapa 2, sem duplicar regra) servida em `app.inovatitech.com.br`, consumindo a API do CRM. Nenhuma regra de negócio no frontend.
- **Backend:** estender o módulo `calendar` com execução em campo (marcos, checklist, fotos, assinatura, sincronização idempotente), reaproveitando autenticação, papéis, auditoria e o notificador do Telegram existentes.
- **Banco:** tabelas novas só com migration contendo RLS + política por tenant + grants mínimos ao papel restrito, e teste de acesso negado entre tenants no mesmo PR. Migration como dono, com re-grant mínimo.
- **Arquivos (foto/assinatura):** armazenamento já usado pelo CRM, com acesso mediado pela API (URL temporária após autorização no backend); nada público por adivinhação de endereço.
- **Offline:** cache de leitura (hoje + amanhã do próprio técnico) e fila de escrita com identificador de idempotência por ação; backend é o árbitro de conflito.

## Etapas (um PR validado por etapa, aprovação agrupada)

1. **Backend de campo + RLS + testes de acesso negado** (matriz do §11 da spec), sem tela nova.
2. **PWA do técnico online:** login do CRM, dia/semana/rota, detalhe e transições de status.
3. **Checklist, fotos e assinatura**, com conclusão gravando no CRM.
4. **Offline e sincronização**, incluindo conflito e reenvio idempotente.
5. **Gestor e cliente:** painel da equipe, fila de solicitações, link seguro do cliente.
6. **Notificações novas** no bot do Telegram já existente.
7. **Publicação** em `app.inovatitech.com.br`: DNS/proxy/TLS, conferência em produção do app e do CRM, plano de volta atrás. Só com aprovação explícita de Carlos e bloco de deploy validado (overlay da VPS, perfil e imagem CI explícitos, como manda a regra do projeto).

## Validação por etapa (EDD)

- Teste que falha primeiro (TDD) para cada comportamento e para cada acesso negado.
- Suíte relevante, typecheck e build de produção verdes no commit proposto, antes de pedir merge — incluindo conferir se arquivos de teste entram no build de produção.
- Evidência anexada ao PR: comandos rodados e resultado, sem segredo na saída.
- Nada de diagnóstico sem log: falha se investiga pela saída exata antes de propor correção.

## Riscos e limites conhecidos

- Este PR é só spec + protótipo estático isolado em `specs/038-app-tecnico/prototype/`; não altera build, rota, migration nem produção, e o protótipo usa dados fictícios.
- A validação do repositório neste PR foi por leitura (estrutura, módulos e specs existentes); build/testes do CRM não foram executados aqui porque nenhum código do CRM muda — eles são obrigatórios a partir da etapa 1, no commit proposto.
- Decisões do §13 da spec podem mudar escopo das etapas 3–6; por isso vêm antes do código.
