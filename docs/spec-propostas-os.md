# Spec — Propostas Comerciais e Ordens de Serviço (OS)

Data: 2026-12-24
Estado: **proposta em PR, sem merge e sem deploy.** Nada aqui altera produção
até aprovação explícita de Carlos, merge e deploy pelo fluxo normal.

Fontes: modelos v2 editáveis aprovados como referência de campos
(`Modelo_Proposta_Comercial_Inova_TI_v2.pdf` e
`Modelo_Ordem_de_Servico_Inova_TI_v2.pdf`, fonte `fonte-modelos.py`) e os
modelos originais enviados por Carlos. Os PDFs são referência de conteúdo;
o sistema grava os dados estruturados e o PDF passa a ser gerado a partir
deles (fatia posterior).

## 1. Estado atual (evidência, main `9a8feba69eea`)

- Existe módulo `backend/src/proposals` (controller/service/DTO) e tabela
  `proposals` com RLS desde `20260720050000_tenant_rls`, mas é uma casca:
  só `title`, `status` (`DRAFT/SENT/ACCEPTED/REJECTED/EXPIRED`),
  `totalValue` digitado pelo cliente da API, `opportunityId`, `companyId`,
  `validUntil`. Sem itens, sem lead, sem desconto/opcionais, sem aprovação
  interna, sem aceite do cliente, sem numeração.
- Não existe Ordem de Serviço: nenhum model, módulo ou rota de OS.
- Nenhum frontend consome `/proposals` hoje (busca em `frontend/` sem
  resultado), então apertar o contrato da API não quebra tela existente.
- Papéis reais no backend: `SUPER_ADMIN/ADMIN/MANAGER/SALES/SUPPORT/VIEWER`.
  Agenda técnica já existe (`calendar_events`, técnico = `assignedToId`).
- Prisma 7.10.1 pinado, Node 24, client gerado fora do git
  (`backend/src/generated/` é gitignored e regenerado no build/postinstall).

## 2. Hierarquia e papéis (regra só no backend)

| Papel do negócio | Papel no CRM           | Pode                                                                                                                         | Não pode                                                                                          |
| ---------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Diretor          | `ADMIN`                | aprovar/devolver proposta (desconto e margem), tudo do gestor, alterar valor de OS vinda de proposta aprovada                | —                                                                                                 |
| Gestor           | `MANAGER`              | criar/editar proposta a partir do lead, enviar ao cliente após aprovação, converter em OS, criar/editar OS, atribuir técnico | aprovar a própria proposta; alterar total de OS vinda de proposta                                 |
| Comercial        | `SALES`                | idem gestor no fluxo comercial                                                                                               | aprovar proposta; alterar total de OS vinda de proposta                                           |
| Técnico          | `SUPPORT`              | executar a OS atribuída a ele (diagnóstico, checklist, fotos, registro de atendimento, status de execução), ver a agenda     | ver custo/margem; criar/editar proposta; alterar qualquer valor aprovado; ver OS de outro técnico |
| Leitura          | `VIEWER`               | ler propostas/OS sem custo/margem                                                                                            | escrever qualquer coisa                                                                           |
| Cliente          | link público com token | ver a proposta/OS dele, aceitar (marcando opcionais) ou recusar, assinar aceite da OS                                        | ver custo/margem/notas internas; acessar qualquer outra rota                                      |

- `SUPER_ADMIN` é papel de plataforma e já furava listas `@Roles` no
  `RolesGuard` existente; a checagem de serviço aceita `ADMIN/SUPER_ADMIN`
  como diretor para não criar inconsistência entre guard e serviço.
- Toda regra acima é aplicada no backend (guard `@Roles` + checagem no
  serviço). Frontend, quando existir, só apresenta e chama a API.
- Custo (`unitCost`, `totalCost`) e margem nunca saem na resposta para
  `SUPPORT`, `VIEWER` nem nas rotas públicas do cliente. A remoção é feita
  no serviço, não na tela.

## 3. Proposta comercial (campos do modelo v2)

Cabeçalho/cliente: número sequencial por tenant/ano (`PROP-2026-0001`),
lead de origem, empresa, contato, oportunidade, título, objetivo, escopo,
fora do escopo, validade, condições/forma de pagamento, prazo de execução,
cronograma resumido, garantia (texto), responsável comercial
(`createdById`).

Itens (`proposal_items`): tipo `EQUIPMENT` (equipamentos), `SERVICE`
(serviços/mão de obra) ou `OPTIONAL` (item opcional, fora do total até o
cliente aceitar); descrição, quantidade, valor unitário, custo unitário
(interno), total da linha calculado no backend, vínculo opcional com
produto/serviço do catálogo, ordem de exibição.

Totais — sempre calculados no backend, nunca aceitos do cliente:
`subtotalEquipment`, `subtotalServices`, `optionalsTotal` (só opcionais
aceitos), `discountValue` (não pode passar de equipamentos + serviços),
`totalValue = equipamentos + serviços + opcionais aceitos − desconto`,
`totalCost` interno e margem derivada (`totalValue − totalCost`).

Fluxo de estados:

```
DRAFT ──submit-approval──▶ PENDING_APPROVAL ──approve (diretor)──▶ APPROVED
  ▲                              │                                    │
  └──────── return (diretor) ────┘                                 send
                                                                      ▼
ACCEPTED ◀── aceite do cliente por link ── SENT ── recusa/expiração ─▶ REJECTED/EXPIRED
  │
  └── convert-to-service-order ──▶ OS criada (snapshot dos valores aprovados)
```

- Edição (inclusive trocar itens) só em `DRAFT`. Depois de enviada, a
  proposta é imutável; correção exige nova proposta (versionamento é fatia
  posterior).
- Enviar ao cliente só a partir de `APPROVED`. **Aprovação do diretor é
  obrigatória para toda proposta nesta fatia** (decisão pendente de Carlos:
  manter sempre ou liberar abaixo de um limite de desconto/margem).
- `PATCH` não muda status nem total: transição só pelos endpoints de ação,
  total só pelo cálculo de itens. Tentar definir `totalValue`/`status`
  direto na API é recusado (400), mesmo chamando a API sem frontend.

Aceite do cliente por link:

- `POST /proposals/:id/send` gera token aleatório de 48 bytes, grava só o
  hash SHA-256 e devolve o token cru **uma única vez** na resposta, junto
  do caminho público. Quem envia o link ao cliente (WhatsApp/e-mail) é o
  comercial; disparo automático é fatia posterior.
- Rotas públicas levam o slug do tenant no caminho
  (`/public/proposals/:tenantSlug/...`) porque a RLS exige contexto de
  tenant: o slug resolve o tenant e tudo roda dentro de
  `prisma.withTenant(...)`, mesmo padrão da página pública `/agendar`.
  O token vai no corpo (POST), nunca na URL, para não cair em log.
- Aceite exige nome do responsável (documento opcional), marca os
  opcionais escolhidos (ids precisam pertencer à proposta), recalcula o
  total, grava data/hora e consome o token (hash apagado). Token expirado,
  proposta vencida ou já aceita/recusada: recusado sem alterar nada.
- Recusa grava motivo opcional e consome o token.

## 4. Ordem de Serviço (campos do modelo v2)

Cabeçalho/classificação: número sequencial (`OS-2026-0001`), proposta de
origem (opcional, única — conversão é idempotente), lead/empresa/contato,
evento da agenda (`calendarEventId`), técnico atribuído, tipo
(instalação, manutenção corretiva/preventiva, visita técnica, contrato
mensal, garantia, outro), prioridade, local (cliente/laboratório/remoto),
áreas de atendimento (lista validada no backend: TI/informática, redes
estruturadas, servidores, firewall/internet, CFTV, controle de acesso,
interfonia, telefonia/PABX, alarme, rastreador veicular, manutenção de
notebook, outro), problema relatado, diagnóstico, observações.

Linhas (`service_order_items`): `SERVICE` (serviços executados, qtd/horas),
`MATERIAL` (materiais/peças) e `EQUIPMENT` (equipamento atendido: marca/
modelo, nº de série/patrimônio, acessórios — registro, fora dos totais).
Valor e custo unitários como na proposta.

Registro de atendimento (`service_order_entries`): data, chegada, saída,
técnico, status (concluído, pendente, aguardando peça, aguardando
aprovação, retorno) e observação. Checklist de qualidade (testes com o
cliente, fotos antes/depois, backup/configuração documentada, local limpo,
cliente orientado, garantia explicada) e URLs de fotos ficam na OS;
upload de foto em si é fatia posterior (storage já existe no CRM).

Valores/pagamento: mão de obra, materiais, deslocamento, subtotal,
desconto (% e/ou R$), total — calculados no backend. Forma de pagamento
(dinheiro, PIX, cartão, boleto, faturado/contrato), chave PIX, favorecido
e vencimento são snapshot na OS. Garantia em dias + texto. Aceite do
cliente por link com o mesmo mecanismo de token da proposta, ao concluir.

Regras de valor aprovado:

- OS convertida de proposta nasce com `approvedTotalValue` = total aceito
  pelo cliente e itens copiados (opcionais aceitos viram linhas de
  serviço). Gestor/comercial **não** alteram o total dessa OS; só o
  diretor, e a alteração fica auditada. Técnico nunca altera valor.
- OS manual (sem proposta, ex.: atendimento avulso) pode ser criada por
  gestor/comercial/diretor com itens e valores; técnico não cria OS.

Execução pelo técnico: `PATCH /service-orders/:id/execution` aceita só
diagnóstico, observações, checklist, fotos e status de execução
(`OPEN/SCHEDULED → IN_PROGRESS → WAITING_PART/WAITING_APPROVAL →
IN_PROGRESS → COMPLETED`). Campo de valor nesse payload é recusado pela
validação global (`forbidNonWhitelisted`) e o serviço também não lê valor
desse caminho. Técnico só enxerga e executa OS atribuída a ele; OS de
outro técnico responde 404 (não vaza existência).

## 5. Banco, RLS e tenant

- Migration aditiva única `20261224010000_propostas_os`: colunas novas
  anuláveis/com default em `proposals` (linhas existentes intactas),
  valores novos nos enums e 5 tabelas novas: `proposal_items`,
  `service_orders`, `service_order_items`, `service_order_entries`,
  `document_sequences` (numeração sequencial por tenant/tipo/ano).
- **Cada tabela nova nasce com RLS na mesma migration**: `ENABLE` +
  `FORCE ROW LEVEL SECURITY` + política `tenant_isolation` com
  `app.tenant_id`, igual ao padrão existente. API continua no papel
  restrito; migration roda como dono no deploy (fluxo já estabelecido).
- Toda consulta filtra `tenantId` além da RLS (defesa em profundidade) e
  vínculos (lead, empresa, contato, oportunidade, produto, serviço,
  técnico, evento) são validados dentro do tenant antes de gravar —
  id de outro tenant é tratado como inexistente.
- Escrita multi-tabela roda em `prisma.withTenant(...)` (transação com
  `app.tenant_id` local), nunca em transação crua sem contexto.
- Auditoria (`audit_logs`) nas ações sensíveis: aprovação, devolução,
  envio, aceite/recusa do cliente, conversão em OS, alteração de valor
  aprovado pelo diretor e aceite da OS.

## 6. API desta fatia (backend, prefixo `/api/v1`)

Propostas: `GET /proposals`, `GET /proposals/:id`, `POST /proposals`,
`PATCH /proposals/:id`, `POST /proposals/:id/submit-approval`,
`POST /proposals/:id/approve`, `POST /proposals/:id/return`,
`POST /proposals/:id/send`,
`POST /proposals/:id/convert-to-service-order`,
`POST /public/proposals/:tenantSlug/view|accept|reject` (público, throttle).

OS: `GET /service-orders`, `GET /service-orders/:id`,
`POST /service-orders`, `PATCH /service-orders/:id` (comercial),
`PATCH /service-orders/:id/execution` (técnico/gestor),
`POST /service-orders/:id/entries`,
`POST /service-orders/:id/send-acceptance`,
`POST /public/service-orders/:tenantSlug/view|accept` (público, throttle).

## 7. Fatia 2 (telas, aceite público, PDF e fotos) — neste PR

Layout híbrido decidido por Carlos: **telas internas do gestor em painel**
(identidade grafite/laranja do CRM) e **página pública do cliente clara
(tipo A)**, no espírito dos modelos v2 (cabeçalho grafite, faixa laranja,
seções numeradas). Técnico vê a OS dele sem custo/margem.

- **CRM**: `/propostas` (lista com filtro/busca, criar a partir do lead —
  inclusive botão "Nova proposta"/"Nova OS" no detalhe do lead) e
  `/propostas/[id]` (editar rascunho com itens/custo interno, enviar para
  aprovação, diretor aprova/devolve com observação, gerar/reenviar link,
  converter em OS com técnico e data, baixar PDF, margem só para
  diretor/gestor/comercial porque a API só manda para eles).
- **CRM**: `/ordens-servico` (lista; técnico só vê a fila dele porque a API
  filtra) e `/ordens-servico/[id]` (classificação, itens, execução do
  técnico com diagnóstico/checklist/status, registro de atendimento, fotos
  antes/depois, edição comercial com trava do valor aprovado, gerar link de
  aceite com a OS concluída, baixar PDF).
- **Aceite público**: `/aceite/proposta/[tenantSlug]` e
  `/aceite/os/[tenantSlug]`. O token vai no **fragmento** da URL (`#token`),
  que o navegador não envia ao servidor — não cai em log nem em referer; a
  página lê o fragmento e manda o token no corpo, como a API exige. Cliente
  confere itens/valores/condições, marca opcionais (total recalculado no
  backend no aceite), aceita com nome/documento opcional ou recusa com
  motivo (proposta). Link expirado/já usado mostra orientação para pedir
  novo link. Página com `noindex`.
- **PDF do cliente** gerado dos dados no layout v2, sem dependência nova
  (gerador mínimo A4/Helvetica em `backend/src/common/pdf.ts` +
  `document-pdf.ts`): `GET /proposals/:id/pdf`,
  `GET /service-orders/:id/pdf` (login; técnico só a OS dele) e
  `POST /public/{proposals,service-orders}/:tenantSlug/pdf` (token no
  corpo). Custo/margem nunca entram, nem para o diretor — é o documento do
  cliente.
- **Envio do link**: sem disparo automático (não há canal de e-mail/WhatsApp
  transacional ligado a propostas/OS hoje). Ao enviar/reenviar, a tela mostra
  o link **uma única vez** (backend guarda só o hash) com copiar + botões
  WhatsApp/e-mail do contato quando cadastrados (mensagem pronta, envio
  manual pelo comercial). O envio/reenvio fica na auditoria
  (`sent_to_client`/`resent_to_client`/`acceptance_sent`). Reenviar proposta
  já enviada gera link novo e invalida o anterior.
- **Fotos da OS**: `POST /service-orders/:id/photos` (multipart, campo
  `photo`) e `GET /service-orders/:id/photos/:filename`, reusando o storage
  do tenant (MinIO/local). Backend valida permissão (técnico responsável,
  gestor ou diretor), tipo real pelos bytes (JPEG/PNG/WebP), até 8 MB e até
  50 fotos; download exige login e visibilidade da OS. A OS guarda só o
  caminho da API em `photoUrls`.
- **Seletor de técnico**: `GET /service-orders/technicians` (comercial/
  gestor/diretor) devolve só id/nome/papel de usuários ativos que podem
  receber OS, porque `/users` é restrito a ADMIN/MANAGER.
- Respostas de proposta/OS agora incluem cliente/contato/lead/responsável/
  técnico (só id/nome/contato) para as telas não precisarem de chamadas
  extras nem exporem dado além do necessário.

Fora desta fatia (próximas): disparo automático do link
(WhatsApp/e-mail/Telegram), financeiro a partir da OS aceita (fatura, PIX
QR/copia-e-cola, baixa), versionamento de proposta enviada, assinatura
eletrônica reforçada, estoque de materiais, visão da OS dentro da agenda.

## 8. Critérios de aceite e prova (TDD/EDD)

1. Totais: equipamentos + serviços − desconto; opcional fora do total até
   o aceite e dentro depois; desconto maior que o subtotal recusado;
   margem calculada e ausente para técnico/leitura/público.
2. Acesso negado direto no serviço/API: técnico não cria/edita proposta,
   não aprova, não altera valor de OS, não vê OS de outro técnico;
   gestor/comercial não aprovam proposta nem alteram total aprovado;
   leitura não escreve; proposta/OS de outro tenant responde 404.
3. Fluxo: rascunho → aprovação do diretor → envio com token → aceite do
   cliente com opcionais → conversão em OS idempotente com snapshot;
   aceite com token errado/expirado/reutilizado recusado.
4. RLS: migration cria as 5 tabelas com `ENABLE`/`FORCE` + política
   `tenant_isolation`; teste de integração de isolamento entre tenants
   para as tabelas novas no mesmo padrão de `rls.spec.ts`
   (`RUN_RLS_INTEGRATION=1`, roda onde há Postgres de teste).
5. Suíte completa do backend, typecheck (inclui specs) e build de
   produção (`tsconfig.build.json`, sem specs) verdes no commit proposto;
   CI do PR (Quality Gate) acompanhada até o fim.

## 9. Decisões pendentes de Carlos (não bloqueiam esta fatia)

- Aprovação do diretor sempre, ou só acima de limite de desconto/margem?
  (Implementado: sempre.)
- Validade padrão da proposta e do link de aceite. (Implementado: link
  expira na validade da proposta ou em 15 dias se não houver validade.)
- Chave PIX/favorecido padrão da Inova TI para pré-preencher a OS.
  (Implementado: campo por OS, sem padrão gravado.)
- Numeração: `PROP-AAAA-NNNN` / `OS-AAAA-NNNN` por ano. (Implementado
  assim; troca de formato é simples antes do primeiro uso real.)

## 10. BuscaCEP e endereço do cliente

- Proposta e OS guardam snapshot do endereço do cliente: CEP, logradouro,
  número, complemento, bairro, cidade e UF (colunas anuláveis, migration
  aditiva `20261224020000_propostas_os_endereco_cep`; RLS herdada das
  tabelas). Na conversão, a OS copia o endereço da proposta aceita.
- Consulta: `GET /api/v1/address-lookup/cep/:cep`, só diretor/gestor/
  comercial (guard + serviço), com limite de 30/min. O backend valida o
  formato (8 dígitos, com ou sem hífen) antes de chamar o ViaCEP, usa
  timeout de 5s, cache de sucesso por 24h e devolve logradouro, bairro,
  cidade, UF, IBGE e DDD normalizados. CEP inexistente vira 404 em pt-BR;
  falha do provedor vira erro controlado orientando preenchimento manual,
  sem vazar corpo/detalhe externo. A tela nunca chama o provedor direto.
- CEP de município inteiro pode vir sem rua/bairro: a tela mantém os campos
  editáveis e pede o complemento manual. Número e complemento do cliente
  nunca são sobrescritos pela consulta.
- Ao salvar proposta/OS, o backend normaliza e valida de novo (CEP gravado
  formatado `00000-000`, UF entre as 27, espaços aparados, vazio limpa o
  campo em edição) — endereço digitado manualmente segue a mesma regra.
- Endereço aparece no detalhe do CRM, na página pública de aceite e no PDF
  do cliente (seção Dados do cliente), nos dois documentos.
