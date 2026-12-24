# Spec — Bloqueio de empresa fecha a agenda pública

Data: 2026-12-23
Estado: correção proposta em PR, sem merge e sem deploy.

## Evidência

Os bloqueios de empresa de dia inteiro, sem técnico atribuído, para
24, 25 e 26/12/2026 e 01 e 02/01/2027 não fechavam os horários de
`/agendar`. Com dois técnicos participantes, cada evento sem técnico
consumia apenas uma unidade de capacidade, deixando a outra livre.

## Regra (backend, sem exceção)

- Evento ocupante `serviceType = BLOCK`, `provider = crm` e
  `assignedToId = null` é bloqueio da empresa: fecha toda a capacidade
  pública no período ocupado, independente do número de técnicos.
- `BLOCK` atribuído a um técnico fecha somente esse técnico.
- Evento ocupante sem técnico que não é `BLOCK` (por exemplo, solicitação
  pública pendente) continua consumindo uma unidade de capacidade.
- Evento externo sem técnico continua não bloqueando a grade pública.
- A mesma função de disponibilidade alimenta a grade de `/agendar` e a
  revalidação no `POST` público de solicitação; horário sob bloqueio de
  empresa não aparece e, se enviado direto à API, é recusado com conflito,
  sem criar lead nem evento.
- Frontend não ganha regra nova: só apresenta o que a API retorna.

## RLS / tenant

Sem tabela nova e sem migration. A leitura pública continua resolvendo o
tenant pelo slug e lendo configuração, técnicos e eventos dentro de
`prisma.withTenant(...)`, com a política RLS existente de `calendar_events`
e a API no papel restrito. O bloqueio de um tenant não fecha outro tenant
porque a consulta já é filtrada por `tenantId` dentro do contexto RLS.

## Fora de escopo

- Criação manual interna de atendimento durante bloqueio (decisão
  operacional do admin) não muda nesta correção.
- Datas, horários e bloqueios já gravados não são alterados; a correção
  passa a respeitá-los após merge e deploy aprovados.

## Critérios de aceite e prova (TDD/EDD)

1. Teste unitário com dois técnicos e bloqueios de empresa de dia inteiro
   em 24, 25, 26/12/2026 e 01, 02/01/2027: todos sem slots; dia vizinho
   aberto continua com slots. O teste falha antes da correção.
2. Teste de que `BLOCK` de um técnico e solicitação pendente sem técnico
   continuam consumindo só uma vaga.
3. Teste de serviço chamando a solicitação pública direta sob bloqueio de
   empresa: conflito, sem criar lead/evento (acesso negado na API).
4. Suíte relevante, typecheck de produção (`tsconfig.build.json`, sem
   specs) e build do backend verdes no commit proposto.
