# Especificação: App do técnico vinculado ao CRM Inova TI

**ID:** `038-app-tecnico`
**Status:** especificação + protótipos com layout híbrido aprovado por Carlos em 2026-12-24 (ver §6.5); etapa 1 (backend de campo) em PR draft empilhado, sem merge e sem deploy
**Data:** 2026-12-24
**Domínio alvo:** `app.inovatitech.com.br` (layout novo; hoje sem função definida neste PR)
**CRM (fonte única):** https://crm.inovatitech.com.br — repositório `Kadu207/inova-crm-ai`
**Protótipos:** [`prototype/index.html`](prototype/index.html) (navegável completo), [`prototype/comparativo.html`](prototype/comparativo.html) (comparativo A × B), [`prototype/layout-a-claro.html`](prototype/layout-a-claro.html) (layout A) e [`prototype/layout-b-painel.html`](prototype/layout-b-painel.html) (layout B) — arquivos estáticos isolados, fora do build do frontend/backend; abrir no navegador, sem servidor e sem dados reais.

## 1. Contexto e evidência (EDD)

Estado verificado no repositório em 2026-12-24 (leitura via GitHub, branch `main`, head `9a8feba69eea556167f7bee9e046e0126fb9a225`):

- A agenda técnica já existe e está em produção: módulo `backend/src/calendar/` (`calendar.controller.ts`, `calendar.service.ts`, `public-availability.ts`, `availability-config.ts`, `telegram-booking-notifier.ts` e testes `*.spec.ts`), rota interna `frontend/app/(crm)/agenda`, página pública `frontend/app/agendar` e `/privacidade`.
- A notificação de solicitação nova no Telegram já existe (`telegram-booking-notifier.ts`); o app do técnico **reutiliza** esse canal, não cria um segundo bot.
- Papéis reais no backend: `SUPER_ADMIN`, `ADMIN`, `MANAGER`, `SALES`, `SUPPORT` (atendimento/técnico) e `VIEWER` (`backend/src/identity/roles.ts`, spec `030-rbac-navigation-roles`).
- Specs existentes vão até `037-calendar-oauth`; por isso esta é a `038`.
- Técnicos atuais: Carlos e Nicolas Henrique. Horário de atendimento: segunda a sexta das 8h às 18h30 e sábado das 8h30 às 12h30. Duração padrão do atendimento: 60 min, com folga/deslocamento de 20 min editável (decisões já registradas na agenda, fases 1 e 2).

Conclusão: o app do técnico **não é um sistema novo com banco próprio**. É uma nova superfície (PWA em `app.inovatitech.com.br`) sobre a mesma API e o mesmo banco do CRM. Qualquer desenho com agenda própria está fora de escopo, porque divergiria do CRM.

## 2. Objetivo

Dar ao técnico em campo (Carlos e Nicolas Henrique) uma tela rápida no celular para: ver o dia, a semana e a rota; abrir o atendimento; registrar chegada, checklist, fotos, observações e assinatura do cliente; concluir ou reagendar — inclusive offline, sincronizando depois. Ao gestor, acompanhar os dois técnicos, atribuir/reatribuir e confirmar solicitações. Ao cliente, acompanhar o próprio atendimento por link seguro, sem conta e sem ver dados de outros clientes.

## 3. Fora de escopo (neste PR e na primeira entrega)

- Merge, deploy, alteração de DNS/proxy do `app.inovatitech.com.br` e qualquer mudança em produção.
- Banco, agenda ou login próprios do app; aplicativo nativo de loja (primeira entrega é PWA instalável).
- Pagamento/cobrança no app, estoque de peças, roteirização automática com otimização matemática e rastreamento contínuo de localização do técnico.
- Mudança nas regras já em produção da página pública `/agendar` (disponibilidade, antecedência, bloqueios de empresa).

## 4. Princípios obrigatórios (regras permanentes de Carlos)

1. **CRM é a fonte única.** O app lê e escreve pela API do CRM; nenhum dado de atendimento nasce ou mora só no app.
2. **Regra só no backend.** Permissão, validação, transição de status, conflito de horário, janela de atendimento e retenção são decididos exclusivamente na API. O frontend só apresenta e chama a API; esconder botão não é controle de acesso.
3. **RLS desde o nascimento.** Toda tabela nova nasce, na mesma migration, com Row Level Security ativa, política de isolamento por tenant e teste de acesso negado entre tenants. A API roda com papel restrito; migration roda como dono, com re-grant mínimo.
4. **SDD + TDD + EDD.** Esta spec antes do código; teste que falha primeiro para cada comportamento; validação contra evidência real (log, saída de teste, produção), nunca contra suposição.
5. **Nada chega a Carlos sem validar.** Build, typecheck e testes relevantes verdes no commit proposto, incluindo o build que a produção roda, antes de pedir aprovação. Aprovações agrupadas numa decisão só sempre que der.
6. **Segredos nunca no chat nem no repositório.** Token do Telegram, chaves e senhas só pelo caminho seguro e variáveis de ambiente da VPS.
7. **pt-BR** em telas, mensagens, erros e documentação.

## 5. Atores e hierarquia de papéis

| Papel | Quem é | O que pode no app do técnico (sempre validado no backend) |
| --- | --- | --- |
| `SUPER_ADMIN` | Operação da plataforma | Tudo do `ADMIN`, em qualquer tenant, com auditoria reforçada. |
| `ADMIN` | Carlos (dono) | Tudo: agenda de todos, atribuição, confirmação/recusa, usuários, disponibilidade, relatórios. |
| `MANAGER` | Gestor | Agenda de todos os técnicos do tenant, atribuir/reatribuir, confirmar/recusar solicitação, reagendar, ver relatórios operacionais. Não gerencia usuários nem financeiro. |
| `SUPPORT` | Técnico (Carlos e Nicolas Henrique quando atuando em campo) | Vê e opera **somente os atendimentos atribuídos a si**: iniciar deslocamento/chegada, checklist, fotos, assinatura, concluir, pedir reagendamento. Não vê agenda do outro técnico, usuários, financeiro nem disponibilidade pública. |
| `SALES` | Vendas | Cria solicitação/atendimento e acompanha status dos que criou; não opera atendimento em campo nem vê fotos/assinatura. |
| `VIEWER` | Somente leitura | Lê agenda e status permitidos; nenhuma escrita. |
| Cliente (sem papel) | Quem solicitou | Acessa por link com token de uso único e expiração; vê só o próprio atendimento: horário, técnico, status e confirmação. Nenhum acesso à API autenticada. |

Regras de hierarquia: papel menor nunca concede papel maior; só `ADMIN`/`SUPER_ADMIN` cria usuário ou muda papel; desativar usuário ou mudar papel corta o acesso na hora (comportamento já entregue na autenticação do CRM e reaproveitado aqui); técnico desativado não recebe atribuição nova e seus atendimentos futuros voltam para a fila do gestor.

## 6. Telas

### 6.1 Técnico (`SUPPORT`, e `ADMIN`/`MANAGER` quando também atendem)

1. **Hoje (dia):** lista cronológica dos atendimentos do dia com horário, cliente, endereço resumido, serviço e status; destaque do próximo; indicador de sincronização (online, pendente, erro). Janela exibida respeita o horário de atendimento configurado no CRM.
2. **Semana:** grade seg–sáb com os atendimentos do próprio técnico, folgas e bloqueios que o afetam; toque num dia abre a visão do dia.
3. **Rota do dia:** atendimentos na ordem agendada, com endereço, tempo de deslocamento previsto (folga de 20 min padrão) e botão para abrir no aplicativo de mapas do aparelho. Sem rastreamento contínuo: localização só é registrada nos marcos de chegada/conclusão, se Carlos aprovar esse registro (decisão pendente, §13).
4. **Detalhe do atendimento:** cliente, contato, endereço completo, serviço, observações da solicitação, histórico resumido do cliente vindo do CRM e ações de status: *a caminho → cheguei → em atendimento → concluído* (ou *não realizado*, com motivo obrigatório).
5. **Execução:** checklist do serviço (itens marcáveis, com item obrigatório bloqueando a conclusão no backend), fotos antes/durante/depois (câmera ou galeria, com legenda), observações, materiais utilizados (texto livre na primeira entrega) e **assinatura do cliente** desenhada na tela, com nome de quem assinou.
6. **Conclusão:** resumo do que será gravado no CRM, pendências do checklist e confirmação; gera a ordem de serviço no CRM e dispara as notificações (§9).
7. **Offline:** banner claro quando sem conexão, fila de alterações pendentes com reenvio manual e automático, e aviso do que ainda não foi confirmado pelo servidor.

### 6.2 Gestor (`ADMIN`/`MANAGER`)

1. **Painel do dia:** os dois técnicos lado a lado, atendimentos, atrasos e solicitações aguardando confirmação.
2. **Semana da equipe:** grade com Carlos e Nicolas Henrique, bloqueios de empresa e de técnico, e conflitos sinalizados pelo backend.
3. **Fila de solicitações:** confirmar escolhendo técnico e deslocamento, recusar com motivo, ou propor novo horário — mesmo fluxo já existente na agenda do CRM, sem duplicar regra.
4. **Atribuição/reatribuição:** mover atendimento entre técnicos com validação de conflito no backend e notificação ao técnico afetado.
5. **Acompanhamento:** status em tempo quase real (atualização ao abrir/recarregar e por notificação), fotos, checklist e assinatura de atendimentos concluídos, exportação existente do CRM.

### 6.3 Cliente (link seguro, sem login)

1. **Confirmação:** horário, serviço, técnico (nome e foto se houver), endereço informado e botão para falar com a Inova TI.
2. **Acompanhamento:** status simples (confirmado, técnico a caminho, em atendimento, concluído), sem expor agenda, outros clientes ou dados internos.
3. **Reagendamento/cancelamento:** solicitar pelo link dentro das regras do backend (antecedência mínima já definida para a página pública); a solicitação cai na fila do gestor e no Telegram, nunca altera a agenda sozinha.
4. **Pós-atendimento:** resumo do serviço e assinatura registrada; avaliação opcional somente se Carlos aprovar (decisão pendente, §13).

### 6.4 Acesso e identidade visual

- Login com o mesmo usuário do CRM (mesma autenticação, sessões e bloqueio por tentativas); sem cadastro público.
- Layout novo em `app.inovatitech.com.br`, identidade da Inova TI já definida: grafite escuro com laranja principal, versão clara alternando e laranja dominante nas chamadas. Mobile-first, alvos de toque grandes, legível sob sol (contraste alto) e utilizável com uma mão.
- PWA instalável (ícone na tela inicial, tela cheia, cache da casca do app), sem loja de aplicativos na primeira entrega.

### 6.5 Decisão de layout — híbrido (Carlos, 2026-12-24)

Carlos aprovou o **layout híbrido**, combinando as duas propostas prototipadas:

- **Layout A — claro em linha do tempo** ([`prototype/layout-a-claro.html`](prototype/layout-a-claro.html)): experiência do **técnico** (`SUPPORT`, e `ADMIN`/`MANAGER` quando atuando em campo) e do **cliente** (link seguro de acompanhamento). Leitura cronológica do dia, foco no próximo atendimento, contraste alto e uso com uma mão em campo.
- **Layout B — painel de comando** ([`prototype/layout-b-painel.html`](prototype/layout-b-painel.html)): experiência do **gestor** (`ADMIN`/`MANAGER`). Visão simultânea dos técnicos, fila de solicitações, atrasos e ações de atribuição/reatribuição.
- O comparativo que embasou a decisão fica em [`prototype/comparativo.html`](prototype/comparativo.html) e o protótipo navegável completo em [`prototype/index.html`](prototype/index.html).

O híbrido é uma decisão de apresentação por papel, não de regra: os dois layouts consomem a mesma API, com permissão, validação e transição decididas exclusivamente no backend (§4). Esconder ou mostrar painel na tela nunca concede acesso; um `SUPPORT` chamando a API do painel do gestor continua negado pelo backend, e o cliente do link seguro só vê o próprio atendimento.

## 7. Fluxos e transições de status

Estados do atendimento (reaproveitando os já existentes na agenda do CRM, estendidos só onde indicado): `REQUESTED` (solicitado) → `CONFIRMED` (confirmado) → `EN_ROUTE` (a caminho, novo) → `IN_PROGRESS` (em atendimento, novo; chegada registrada como marco) → `COMPLETED` (concluído); saídas: `CANCELLED` (cancelado, preservando histórico) e `NO_SHOW`/`NOT_DONE` (não realizado, com motivo). Reabertura de cancelado volta para solicitado/confirmado, como já é hoje.

- Toda transição é validada no backend (quem pode, a partir de qual estado, com quais campos obrigatórios). Transição inválida retorna erro em pt-BR e não grava nada.
- Concluir exige checklist obrigatório completo e assinatura — ou justificativa registrada quando o cliente não estiver presente (regra a confirmar com Carlos, §13).
- Conflito de horário do mesmo técnico (incluindo deslocamento) é recusado pelo backend, inclusive em atribuição pelo gestor e em sincronização offline atrasada.
- Bloqueio de empresa fecha todos os técnicos e bloqueio de técnico fecha só aquele técnico, como já corrigido para a página pública; o app apenas exibe o resultado.

## 8. Offline e sincronização

- **Leitura offline:** o app guarda, no aparelho, os atendimentos do dia e do dia seguinte do próprio técnico (cache cifrado pelo sistema operacional do aparelho, limpo no logout e na desativação do usuário).
- **Escrita offline:** cada ação (status, checklist, observação, foto, assinatura) entra numa fila local com identificador único gerado no aparelho (idempotência), data/hora do aparelho e do registro. Ao voltar a conexão, a fila é enviada em ordem; o backend confirma, recusa com motivo ou pede resolução de conflito.
- **Conflito:** se o atendimento mudou no servidor enquanto o técnico estava offline (ex.: gestor reatribuiu ou cancelou), o backend prevalece para atribuição/horário/status; registros de campo (fotos, checklist, assinatura) são preservados e sinalizados para o gestor, nunca descartados em silêncio.
- **Fotos e assinatura** sobem em segundo plano com retomada; atendimento pode ser concluído offline e só é dado como confirmado após o servidor aceitar. A tela diferencia *registrado no aparelho* de *confirmado no CRM*.
- **Limites:** fila e cache têm tamanho e validade definidos; foto é comprimida no aparelho antes do envio, mantendo legibilidade; nenhum dado de outro técnico ou de financeiro é baixado para o aparelho do técnico.

## 9. Notificações (Telegram e app)

Reutilizar o bot e o notificador já em produção (`telegram-booking-notifier.ts`), sem segundo bot e sem segredo novo no chat:

| Evento | Quem recebe | Canal |
| --- | --- | --- |
| Solicitação nova pela página pública | Gestor (já existe hoje) | Telegram |
| Atendimento atribuído/reatribuído a mim | Técnico afetado | Telegram + aviso no app |
| Lembrete do próximo atendimento (antecedência a definir) | Técnico | Telegram + aviso no app |
| Técnico a caminho / chegou / concluiu | Gestor; cliente pelo link de acompanhamento | Telegram (gestor) |
| Cancelamento ou reagendamento pedido pelo cliente | Gestor e técnico afetado | Telegram |
| Falha de sincronização persistente | Técnico e gestor | Aviso no app; Telegram ao gestor se passar do limite definido |

Notificação nunca contém dado sensível desnecessário (sem documento, sem endereço completo do cliente no corpo, quando der para resumir) e sempre leva de volta ao atendimento no CRM/app autenticado. Falha de envio de notificação não desfaz a operação gravada; fica registrada para reenvio.

## 10. Vínculo com o CRM (fonte única) e dados

- **Mesma API, mesmo banco, mesmo tenant.** O app consome endpoints do módulo de agenda do CRM, estendidos quando necessário (execução em campo), sempre autenticados e autorizados no backend.
- Entidades reaproveitadas: evento de agenda/atendimento, cliente/contato/empresa, usuário técnico, disponibilidade e bloqueios, lead/conversa de origem quando houver.
- Entidades novas previstas (só com migration + RLS + teste de acesso negado, §11): registro de execução do atendimento (marcos de deslocamento/chegada/conclusão), item de checklist respondido, foto do atendimento, assinatura, fila de sincronização processada (idempotência) e vínculo de notificação. Nomes definitivos saem no plano técnico após aprovação desta spec.
- Toda escrita do app aparece no CRM (histórico do cliente e agenda) e toda mudança no CRM aparece no app na próxima sincronização. Não existe "importar/exportar agenda" entre app e CRM.
- LGPD: finalidade registrada, retenção de fotos/assinatura definida com Carlos, acesso mínimo por papel, auditoria de quem viu/alterou, e exclusão/anonimização seguindo o que já existe no CRM. Link do cliente expira e pode ser revogado pelo gestor.

## 11. Segurança, RLS e testes de acesso negado

Para cada tabela nova, na mesma migration: `ENABLE ROW LEVEL SECURITY`, política de isolamento por tenant, grants mínimos ao papel restrito da API e teste automatizado provando que um tenant não lê nem escreve linha de outro. Migration roda como dono, com re-grant mínimo, como já é o padrão do projeto.

Matriz mínima de testes de acesso negado, chamando a API diretamente (não pela tela):

1. `SUPPORT` lê/edita atendimento de outro técnico → negado; lista só retorna os próprios.
2. `SUPPORT` acessa usuários, financeiro e disponibilidade pública → negado.
3. `VIEWER` tenta qualquer escrita (status, checklist, foto, assinatura) → negado.
4. `SALES` tenta concluir atendimento ou ver foto/assinatura → negado.
5. `MANAGER` tenta criar usuário ou mudar papel → negado; `ADMIN` consegue.
6. Usuário de outro tenant lê/escreve atendimento, foto, checklist ou assinatura deste tenant → negado (API e RLS).
7. Link de cliente expirado, revogado ou de outro atendimento → negado, sem vazar existência do registro.
8. Sem autenticação, qualquer endpoint do app → `401`; token de outro escopo (ex.: integração) → negado nas rotas de campo.
9. Transição inválida, conclusão sem checklist obrigatório/assinatura e conflito de horário → recusados pelo backend mesmo com a tela burlada.
10. Reenvio da mesma ação offline (mesmo identificador de idempotência) não duplica registro nem notificação.

## 12. Critérios de pronto

### 12.1 Deste PR (spec + protótipo)

- [ ] Spec completa aprovada por Carlos, com as decisões do §13 respondidas ou explicitamente adiadas.
- [x] Layout híbrido aprovado por Carlos em 2026-12-24 (§6.5): A claro em linha do tempo para técnico/cliente, B painel de comando para gestor, com comparativo e protótipos A/B neste PR.
- [ ] Protótipo navegável conferido por Carlos no celular: telas de técnico (dia/semana/rota/atendimento/checklist/foto/assinatura/offline), gestor e cliente, com dados fictícios claramente marcados.
- [ ] Nenhum arquivo de produção, build, rota ou migration alterado; PR sem merge e sem deploy.
- [ ] Validação local do protótipo e desta spec registrada no PR (o que rodou e o que passou).

### 12.2 Da primeira entrega funcional (PRs seguintes, um por etapa)

- [ ] Técnico entra com o login do CRM, vê só a própria agenda do dia/semana/rota e conclui um atendimento real com checklist, foto e assinatura gravados no CRM.
- [ ] Gestor atribui/reatribui e confirma solicitação pelo app, com conflito recusado pelo backend.
- [ ] Cliente acompanha pelo link seguro, sem conta e sem ver dado de outro cliente.
- [ ] Offline: concluir atendimento sem conexão e sincronizar depois, sem duplicar e sem perder foto/assinatura.
- [ ] Notificações do §9 chegando no Telegram existente, sem segredo novo exposto.
- [ ] Tabelas novas com RLS na mesma migration e testes de acesso negado do §11 verdes.
- [ ] Build de produção, typecheck e suíte relevante verdes no commit proposto antes de pedir merge; deploy só com aprovação explícita e bloco validado, conferindo `app.inovatitech.com.br` e o CRM depois.

## 13. Decisões para Carlos (agrupadas, uma aprovação só)

1. **Formato:** PWA instalável em `app.inovatitech.com.br` na primeira entrega (recomendado), sem loja de aplicativos. Confirma?
2. **Assinatura obrigatória** para concluir, com justificativa quando o cliente não estiver presente (recomendado)? Ou conclusão sem assinatura liberada?
3. **Localização:** registrar só marcos de chegada/conclusão (recomendado), sem rastreamento contínuo. Confirma?
4. **Checklist:** um modelo único por tipo de serviço, editável pelo gestor no CRM (recomendado)? Quais serviços entram primeiro?
5. **Cliente:** link de acompanhamento e pedido de reagendamento já na primeira entrega (recomendado)? Avaliação pós-atendimento entra agora ou depois?
6. **Lembretes no Telegram:** com quanta antecedência para o técnico (sugestão: na véspera à noite e 1h antes)?
7. **Retenção de fotos/assinatura:** por quanto tempo guardar e quem pode ver depois de concluído (sugestão: gestor e técnico do atendimento)?

## 14. Plano de implementação após aprovação (resumo)

Detalhe em [`plan.md`](plan.md) e tarefas em [`tasks.md`](tasks.md). Ordem proposta, cada etapa em PR próprio validado antes de pedir merge: (1) backend de execução em campo + RLS + testes de acesso negado; (2) PWA do técnico (dia/semana/rota/atendimento) online; (3) checklist/foto/assinatura; (4) offline/sincronização; (5) gestor e cliente; (6) notificações novas no Telegram existente; (7) publicação em `app.inovatitech.com.br` com conferência em produção. Nenhuma etapa começa sem a anterior validada.
