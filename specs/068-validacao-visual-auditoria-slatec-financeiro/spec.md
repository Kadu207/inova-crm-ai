# Spec 068 — Defeitos da validação visual de 2026-12-27 (Auditoria, slatec, Financeiro)

Data: 2026-12-27. Base: main `6f17324c4d0b` (produção api/frontend `7ca4a6b3d71e`,
`IDEMPOTENCY_REQUIRE_KEY` ligado). Sem merge/deploy sem aprovação de Carlos presente.

## Relato (validação visual de Carlos)

1. Auditoria mostra só logins; contadores "Operações no CRM" e "Operações no
   slatec" em 0.
2. Slatec Layout A/B: "Selecione o técnico…" (lembrete Telegram) vazio —
   deveria listar Carlos Eduardo/Admin e Nicolas Henrique.
3. Financeiro sem lançamentos — defeito ou ausência real de dados? Não criar dado.

## Causas com evidência (reprodução em Postgres real, RLS, papel restrito)

Reprodução local (migrations do repo, papel `crm_app` NOSUPERUSER/NOBYPASSRLS,
pipeline Nest real guard→interceptors→handler):

- Escrita humana CRM e slatec **persiste e conta** (`bySource {crm:1, slatec:1}`):
  interceptor, RLS e contadores funcionam para usuário real.
- Escrita com token de serviço (`sub='n8n-service'`, idem `api-token`) **some em
  silêncio**: `audit_logs.user_id` é FK para `users`, o insert falha, o
  interceptor captura e só loga warn. São justamente as escritas automáticas de
  produção (lead inbound e sync de conversa via n8n) — por isso a tela só tinha
  logins e contadores 0 enquanto não houve escrita humana pós-spec 051.
- Registros explícitos de domínio (execução de campo, config/entrega de
  lembrete, agente de IA, sequência de documento) nascem **sem
  `metadata.source`**: o filtro por origem e os contadores nunca os enxergam.
- Slatec: a lista de técnicos do seletor era derivada **só dos atendimentos
  dos próximos 7 dias** (`appointments[].assignedTo`). Sem atendimento na
  janela, seletor vazio — mesmo com técnicos cadastrados e ativos.
- Financeiro: **ausência real de dados, não defeito de leitura**. `GET
/invoices` lista por tenant (provado: vazio sem invoice, 1 com invoice
  semeada, outro tenant não vaza — RLS). Só o formulário "Lançar serviço"
  cria invoice; OS/proposta não geram lançamento automaticamente. A tela não
  dizia isso, então "vazio" parecia defeito.

## Escopo

1. **Auditoria — ator de serviço registrado** (backend): quando `userId` não
   existe em `users` (FK), `AuditService.log` grava uma vez com `userId`
   nulo e `metadata.actorId`/`actorKind='service'`, preservando
   origem/método/resultado. Falha de FK na primeira tentativa não inseriu
   nada, então a segunda gravação não duplica. Outras falhas continuam
   propagando (interceptor loga warn e não quebra a operação).
2. **Auditoria — origem nos registros explícitos**: execução de campo e
   lembretes = `slatec`; agente de IA e sequência de documento = `crm`.
   Invariante: contador por origem = total do filtro por origem na lista.
   Login continua sem origem (não é operação).
3. **Slatec — técnicos do backend**: novo `GET /calendar/field/technicians`,
   só gestor (SUPER_ADMIN/ADMIN/MANAGER, papel conferido no banco), retorna
   usuários **ativos** do tenant que executam em campo
   (SUPER_ADMIN/ADMIN/SUPPORT — mesma regra que já valida quem pode receber
   lembrete), só `id/name/role`. Frontend (Layout A e B, mesmo painel) busca
   essa lista; não deriva mais de atendimentos. Técnico/comercial/viewer
   negados direto na API (403), mesmo chamando fora da tela.
4. **Financeiro — estado vazio honesto**: texto diz que nenhum lançamento
   existe ainda, que lançamento nasce do formulário e que OS/propostas não
   geram lançamento sozinhos. Nenhum dado criado, nenhuma regra nova.

Fora de escopo: migration/tabela nova (RLS existente cobre `audit_logs` e
`users`), gerar invoice a partir de OS/proposta (decisão de produto de
Carlos), auditar booking público sem usuário, mudar contadores para excluir
registros explícitos.

## Idempotência (classificação)

- `GET /calendar/field/technicians`: leitura sem efeito (classe A).
- Gravação de auditoria: registro de tentativa; repetição da operação é nova
  tentativa e gera novo registro (não forçar idempotência). O retry interno
  pós-FK só roda quando nada foi inserido — repetir não duplica a mesma
  gravação. Replay idempotente de escrita sensível continua respondendo pelo
  núcleo da spec 061; a auditoria registra a tentativa recebida.
- Nenhuma rota de escrita nova; nenhuma chave nova exigida.

## Critérios de pronto (prova)

- TDD: teste que falha primeiro para (a) ator de serviço, (b) origem nos
  explícitos, (c) endpoint de técnicos + acesso negado, (d) seletor não
  derivar de atendimentos.
- Integração Postgres real + RLS + papel restrito: escrita `n8n-service`
  persiste e conta; técnicos retornam ADMIN+SUPPORT ativos do tenant e não
  vazam outro tenant; financeiro vazio/com dado isolado.
- Acesso negado direto na API: SUPPORT/SALES/VIEWER em
  `GET /calendar/field/technicians` (guard + regra no serviço com papel do
  banco); auditoria segue só ADMIN/MANAGER (spec 051).
- Suíte backend + frontend, lint, build de produção (backend e frontend) e
  CI do PR verdes. Segunda passada adversarial antes de entregar.
