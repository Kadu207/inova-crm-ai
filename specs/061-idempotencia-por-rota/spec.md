# Spec 061 — Idempotência por rota: matriz, chave por tentativa e efeitos externos

Decisão de Carlos (2026-12-26): idempotência aprovada em spec com matriz por
rota. Esta spec **não implementa código**: define a política, inventaria as
230 rotas HTTP da API na main `1abfbb576531` (37 controllers) mais as
operações não-HTTP críticas, classifica cada uma e ordena a implementação em
fatias por risco. A spec 060 (class-validator) é outra frente e não é tocada.
Base reconferida ao versionar: main `d02d880d6dc8` (merge do PR #75) difere
de `1abfbb576531` só em `backend/package.json`, `package-lock.json`,
`backend/Dockerfile` e `specs/060-class-validator-hoist/spec.md` — nenhuma
rota ou controller mudou, matriz válida sem alteração de classificação.

## Regra permanente (vale para todos os projetos)

Toda operação que pode ser repetida por retry, clique duplo, rede instável,
fila offline ou reexecução de bloco termina no mesmo estado, sem duplicar
efeito financeiro, OS, agendamento ou notificação. Criação intencional nova
continua criando registro novo: a proteção é a **chave de idempotência por
tentativa**, não o bloqueio da ação. Backend é a única fonte da regra; o
frontend só gera a chave junto da intenção e a repete no retry.

## Classes

- **A — idempotente provada hoje:** leitura, substituição absoluta,
  máquina de estados com guarda, unique constraint ou chave já existente.
  Evidência citada na matriz; onde a prova é só por construção (GET/PATCH),
  o teste de repetição da fatia correspondente confirma.
- **B — deve ser idempotente e não está provada:** transição/efeito que hoje
  pode duplicar ou republicar em retry/clique duplo/corrida.
- **C — criação com chave por tentativa:** `Idempotency-Key` obrigatória,
  escopo `tenant + ator + operation_id + chave`, fingerprint do payload,
  replay da resposta sem reexecutar.
- **D — ação nova por desenho:** repetir intencionalmente executa de novo
  (login, nova mensagem, reenvio de cobrança, exportação). Só se impede a
  duplicidade acidental da mesma tentativa quando indicado.
- **E — append-only/auditoria:** cada fato entra uma vez
  (`client_mutation_id` unique no próprio registro); correção é novo
  lançamento referenciando o anterior, nunca replay nem update do histórico.

Contagem HTTP: A=148 · B=51 · C=28 · D=3 ·
E=0 nas rotas (auditoria é efeito interno, classe E na seção não-HTTP).
Total 230 rotas. Prefixo global `/api/v1` omitido na matriz
(`/health` fora do prefixo).

## Achados que mandam no desenho (evidência na main)

1. **Financeiro duplica hoje.** `POST /invoices/:id/payments`
   (`finance.service.ts:registerPayment`) cria `Payment` sem chave e sem
   transação: pagamento parcial repetido duplica se couber no saldo, e duas
   requisições simultâneas passam no check de saldo e gravam as duas.
   `markPaid` barra a segunda vez sequencial (saldo <= 0), mas não a corrida.
   `reopen` republica evento na repetição; `charge` e
   `receivables/alerts/run` geram evento/alerta Telegram a cada execução,
   sem marcador de envio.
2. **Não existe `Idempotency-Key` HTTP** em nenhuma rota. O que existe:
   claim Redis de worker (`platform/idempotency` + `redis.service.ts`,
   `SET NX` TTL 7 dias, escopo tenant+chave, sem fingerprint/estado/resposta
   e com `tenantId` vindo do corpo — corrigir na fatia 0), `FieldSyncOperation`
   com `unique(tenant,idempotencyKey)` + `payloadHash` + resultado gravado
   (modelo a seguir), e outbox com `unique(tenant,idempotencyKey)` mas chave
   **aleatória a cada publish** — não deduplica retry do chamador.
3. **Dedup boa onde o provedor dá ID:** conversa/mensagem Chatwoot
   (`unique(tenant,chatwootId)`, `unique(tenant,chatwootMessageId)`),
   calendário externo (`unique(tenant,provider,externalId)`), conversão
   proposta→OS (`unique(proposalId)`, devolve a OS existente), lembretes de
   rota (`unique(tenant,calendarEventId,userId,leadMinutes,eventStartsAt)`),
   SLA (`unique(tenant,protocol)`, `unique(tenant,dayKey)`).
4. **Público e legado:** booking público deduplica sequencial por
   WhatsApp/slot, mas concorrente duplica contato+lead+evento+Telegram
   (sem unique/lock); webhook legado `/webhooks/chatwoot` cria lead a cada
   retry; bulk import duplica todas as linhas em retry; run de agente de IA
   duplica sugestão/custo. Padrão recorrente: check-then-act fora de lock
   segura repetição sequencial e falha na concorrente — update condicional
   (`where` com status/token esperado) é exigência das transições.

## Desenho backend (obrigatório nas fatias)

- Tabela `idempotency_records` nasce com RLS `ENABLE`+`FORCE` e política de
  isolamento por tenant **na mesma migration**, grants mínimos ao papel da
  API, teste de acesso negado entre tenants e sem contexto de tenant.
  Colunas: `tenant_id`, `actor_type` (`user|public|platform|token`),
  `actor_id`/`actor_scope_hash`, `operation_id` estável da matriz (não URL
  crua), `idempotency_key`, `request_fingerprint` (HMAC canonicalizado com
  pepper; IDs do path entram no fingerprint), `state`
  (`in_progress|completed|failed`), `owner_token` (fencing),
  `attempt_count`, `response_status`, `resource_type`, `resource_id`,
  `response_snapshot` (exceção justificada, cifrado no envelope existente),
  `lease_expires_at`, `expires_at`, `completed_at`.
  Unique composto `(tenant_id, actor_type, actor, operation_id, chave)`:
  chave igual em outro tenant/ator é independente, sem oráculo de existência.
- **Claim + domínio + outbox na mesma transação Postgres.** Interceptor que
  grava chave, executa e depois grava resposta tem janela de duplicidade em
  crash/timeout e não é aceito. Handler que não cabe numa transação é saga
  com estados declarados por rota, não classe C pura.
- Concorrência arbitrada pelo `INSERT` unique (nunca check-then-insert);
  perdedor lê o vencedor: `completed` → replay; `in_progress` → `409` +
  `Retry-After`. Mesma chave com fingerprint divergente → `422`, sem executar.
- Replay passa pelos guards **atuais** (papel, tenant, usuário ativo);
  recurso expurgado por LGPD → `410` sem corpo. Resposta reconstruída relendo
  o recurso por padrão; snapshot só onde reconstruir é impossível, com TTL
  curto, cifrado e dentro do expurgo. Nunca gravar resposta com segredo/token.
  Header `Idempotency-Replayed: true` no replay.
- Erros: 4xx determinístico pode ser gravado/replayado ou liberar a chave —
  escolha declarada por rota; 5xx com rollback → retryável; 5xx após commit
  → registro já `completed` na transação, retry replaya o sucesso. Nunca
  gravar 500 como `completed` nem apagar chave com efeito possivelmente
  commitado.
- TTL: 7 dias rotas autenticadas (fila offline do slatec atravessa fim de
  semana), 24–48h público; lease de `in_progress` 2–5 min com fencing —
  dono zumbi que conclui após takeover é rejeitado pelo `owner_token`.
- Chave do cliente é entrada não confiável: formato/entropia validados
  (UUIDv4/128 bits), nunca usada para autorização/tenant/identidade.
  Classe C sem chave → `400` fail-closed. No frontend a chave nasce com a
  intenção (abrir formulário/montar tentativa), persiste no rascunho/fila e
  só troca com intenção nova; gerar no clique derrota a proteção.
- Público sem ator: escopo `tenant resolvido no servidor + superfície +
  chave`, TTL curto, rate-limit, resposta de replay genérica sem PII de
  terceiro, nunca IP como identidade. Aceite de proposta/OS: ator é o hash
  do token de aceite; token revogado/expirado não replaya sucesso antigo.
- **Efeitos externos** (Telegram/WhatsApp/e-mail/PIX/webhook de saída) nascem
  de linha de outbox na transação de domínio, com `event_id` determinístico
  derivado do fato (corrigir o publish aleatório) e ledger de envio por
  destino (`pending|sent|unknown|failed`). Timeout ambíguo = `unknown`, sem
  reenvio automático de cobrança/WhatsApp: reconciliação/alerta. PIX com
  `txid` determinístico do recebível. Webhook de saída repete o mesmo
  `event_id` assinado para o receptor deduplicar.
- Webhook de entrada é dedup própria: `unique(tenant, provedor, event_id)`
  + HMAC + janela anti-replay; quando o provedor troca o `event_id` no
  retry, dedup pelo fato de domínio (`externalId`). Não reusar a tabela HTTP.
- Transições de estado são idempotentes por máquina de estados +
  pré-condição/versão (segunda chamada devolve estado atual ou `409`), não
  por replay de snapshot. `DELETE` repetido: `204`/`404` consistente.

## Matriz por rota (HTTP)

Papéis resumidos do controller; regra e permissão continuam só no backend.

### `address-lookup/address-lookup.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /address-lookup/cep/:cep | ...COMMERCIAL | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |

### `ai-agents/ai-agents.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /ai/agents | ...AGENT_ROLES | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /ai/agents/runs | ...AGENT_ROLES | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /ai/agents/:agentId/run | ...AGENT_ROLES | C | execução de agente cria run/sugestão | clique duplo duplica run |
| POST /ai/agents/runs/:id/approve | ...AGENT_ROLES | B | aprova sugestão e pode aplicar efeito | máquina de estados a provar |
| POST /ai/agents/runs/:id/reject | ...AGENT_ROLES | B | rejeita sugestão | idem |

### `ai-toolbelt/ai-toolbelt.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| POST /ai/leads/:id/qualify | ADMIN, MANAGER, SALES | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /ai/suggest-next-step | ...ASSIST_ROLES | A | consulta/computação sem efeito durável conhecido | provar que não persiste; se persistir vira C |
| POST /ai/conversations/:id/summarize | ...ASSIST_ROLES | A | consulta/computação sem efeito durável conhecido | provar que não persiste; se persistir vira C |
| POST /ai/conversations/:id/suggest-reply | ...ASSIST_ROLES | A | consulta/computação sem efeito durável conhecido | provar que não persiste; se persistir vira C |
| POST /ai/conversations/:id/assist-async | ...ASSIST_ROLES | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| GET /ai/suggestions | ...ASSIST_ROLES | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |

### `audit/audit.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /audit | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /audit/summary | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |

### `auth/auth.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| POST /auth/register | público | C | cria tenant/usuário | unique slug/email barra duplicado |
| POST /auth/login | público | D | login cria sessão; tentativa nova por desenho | rate-limit/lockout já existem |
| POST /auth/refresh | SUPER_ADMIN, ADMIN, MANAGER, SALES, SUPPORT, VIEWER | B | rotação refresh; replay deve revogar família | tokenHash unique; provar replay |
| POST /auth/logout | SUPER_ADMIN, ADMIN, MANAGER, SALES, SUPPORT, VIEWER | A | revoga sessão; repetir no-op/401 | revogação idempotente |
| POST /auth/change-password | SUPER_ADMIN, ADMIN, MANAGER, SALES, SUPPORT, VIEWER | D | troca senha e derruba sessões; ação nova | exige senha atual |
| GET /auth/me | autenticado | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |

### `billing/billing.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /payments | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /payments/:id | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /payments | ADMIN | C | cria pagamento avulso | billing create sem chave |
| PATCH /payments/:id | ADMIN | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |

### `blueprint/blueprint.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /pipelines/:pipelineId/blueprint/transitions | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /pipelines/:pipelineId/blueprint/transitions | ADMIN | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /pipelines/:pipelineId/blueprint/transitions/:transitionId | ADMIN | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| DELETE /pipelines/:pipelineId/blueprint/transitions/:transitionId | ADMIN | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |

### `bulk/bulk.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /bulk/jobs | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /bulk/jobs/:id | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /bulk/jobs/:id/download | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /bulk/export | ADMIN, MANAGER | D | exportação gera job/arquivo novo por tentativa | impedir clique duplo com chave curta |
| POST /bulk/import | ADMIN, MANAGER | B | importação em massa; retry duplica registros | alvo job id+hash arquivo+upsert |

### `calendar/calendar.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /calendar/events | ADMIN, MANAGER, SALES, SUPPORT, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /calendar/events/export.csv | ADMIN, MANAGER, SALES | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /calendar/technicians | ADMIN, MANAGER, SALES, SUPPORT, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /calendar/availability-config | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| PUT /calendar/availability-config | ADMIN, MANAGER | A | substituição absoluta de configuração | mesmo payload = mesmo estado; auditoria E |
| GET /calendar/public/availability | público | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /calendar/public/booking-requests | público | C | solicitação pública cria lead+evento+Telegram | dedup sequencial por WhatsApp/slot existe; concorrente duplica contato+lead+evento+Telegram (sem unique/lock) |
| POST /calendar/events | ADMIN, MANAGER, SALES | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /calendar/events/:id | ADMIN, MANAGER, SALES | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| POST /calendar/events/:id/confirm | ADMIN, MANAGER, SALES | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /calendar/events/:id/reject | ADMIN, MANAGER, SALES | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| DELETE /calendar/events/:id | ADMIN, MANAGER, SALES | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |
| GET /calendar/connect/:provider | ADMIN, MANAGER, SALES | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /calendar/oauth/exchange | ADMIN, MANAGER, SALES | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /calendar/sync | ADMIN, MANAGER, SALES | B | sync calendário externo; retry deve convergir | unique(tenant,provider,externalId) |

### `calendar/field-execution.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /calendar/field/appointments | SUPER_ADMIN, ADMIN, MANAGER, SUPPORT | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /calendar/events/:id/field | SUPER_ADMIN, ADMIN, MANAGER, SUPPORT, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /calendar/events/:id/field/transition | SUPER_ADMIN, ADMIN, SUPPORT | A | transição de campo com replay | FieldSyncOperation unique(tenant,idempotencyKey)+payloadHash |
| POST /calendar/events/:id/field/checklist | SUPER_ADMIN, ADMIN, MANAGER | A | checklist de campo com replay | idem FieldSyncOperation |
| PATCH /calendar/events/:id/field/checklist/:itemId | SUPER_ADMIN, ADMIN, SUPPORT | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| POST /calendar/events/:id/field/photos | SUPER_ADMIN, ADMIN, SUPPORT | A | registra foto por storageKey; retorna existente | unique(tenant,storageKey) field-execution addPhoto |
| POST /calendar/events/:id/field/signature | SUPER_ADMIN, ADMIN, SUPPORT | B | assinatura set absoluto; upload gera objeto novo | setSignature absoluto; upload sem dedup |
| POST /calendar/events/:id/field/photos/upload | SUPER_ADMIN, ADMIN, SUPPORT | B | upload foto MinIO; retry duplica objeto | unique(tenant,storageKey) só se mesma chave |
| GET /calendar/events/:id/field/photos/:photoId | SUPER_ADMIN, ADMIN, MANAGER, SUPPORT | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /calendar/events/:id/field/signature/upload | SUPER_ADMIN, ADMIN, SUPPORT | B | upload assinatura; retry duplica/sobrescreve | alvo chave |
| GET /calendar/events/:id/field/signature | SUPER_ADMIN, ADMIN, MANAGER, SUPPORT | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /calendar/events/:id/field/client-link | SUPER_ADMIN, ADMIN, MANAGER | C | criação de registro novo | chave de idempotência por tentativa |
| DELETE /calendar/events/:id/field/client-link | SUPER_ADMIN, ADMIN, MANAGER | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |
| GET /calendar/public/field/:token | público | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |

### `calendar/field-route-reminders.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /calendar/field/route | SUPER_ADMIN, ADMIN, MANAGER, SUPPORT | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /calendar/field/reminders/configs | SUPER_ADMIN, ADMIN, MANAGER, SUPPORT | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| PUT /calendar/field/reminders/configs/:userId | SUPER_ADMIN, ADMIN, MANAGER | A | substituição absoluta de configuração | mesmo payload = mesmo estado; auditoria E |
| GET /calendar/field/reminders/deliveries | SUPER_ADMIN, ADMIN, MANAGER, SUPPORT | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |

### `companies/companies.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /companies | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /companies/:id/contacts | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /companies/:id/leads | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /companies/:id | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /companies | ADMIN, MANAGER, SALES | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /companies/:id | ADMIN, MANAGER, SALES | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| DELETE /companies/:id | ADMIN, MANAGER, SALES | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |

### `config/config.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /config | ADMIN | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /config/:key | ADMIN | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| PUT /config | ADMIN | A | substituição absoluta de configuração | mesmo payload = mesmo estado; auditoria E |

### `contacts/contacts.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /contacts | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /contacts/search | ADMIN, MANAGER, SALES, VIEWER | A | consulta/computação sem efeito durável conhecido | provar que não persiste; se persistir vira C |
| GET /contacts/:id/leads | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /contacts/:id/opportunities | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /contacts/:id/conversations | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /contacts/:id | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /contacts | ADMIN, MANAGER, SALES | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /contacts/:id | ADMIN, MANAGER, SALES | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| DELETE /contacts/:id | ADMIN, MANAGER, SALES | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |

### `contracts/contracts.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /contracts | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /contracts/:id | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /contracts | ADMIN, MANAGER, SALES | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /contracts/:id | ADMIN, MANAGER, SALES | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |

### `conversations/conversations.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /conversations | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /conversations/sync-health | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /conversations/backfill | ADMIN, MANAGER | B | backfill; retry pode duplicar mensagem | unique chatwootMessageId mitiga |
| POST /conversations/sync | ADMIN, MANAGER, SALES | B | sync conversas; retry deve convergir | upsert por chatwootId; provar |
| GET /conversations/:id | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /conversations | ADMIN, MANAGER, SALES | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /conversations/:id | ADMIN, MANAGER, SALES | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |

### `coql/coql.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| POST /coql/query | ADMIN | A | consulta somente leitura | sem efeito durável |

### `custom-fields/custom-fields.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /custom-fields | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /custom-fields/:id | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /custom-fields | ADMIN, MANAGER | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /custom-fields/:id | ADMIN, MANAGER | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| DELETE /custom-fields/:id | ADMIN, MANAGER | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |

### `dashboard/dashboard.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /dashboard/summary | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /dashboard/activity | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |

### `finance/finance.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /invoices | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /invoices/receivables/summary | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /invoices/receivables/alerts/run | ADMIN, MANAGER | B | alertas Telegram + eventos a cada execução | runReceivableAlerts sem marcador de envio |
| GET /invoices/:id | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /invoices | ADMIN, MANAGER | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /invoices/:id | ADMIN, MANAGER | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| POST /invoices/:id/approve | ADMIN, MANAGER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /invoices/:id/pay | ADMIN | B | quita saldo; 2ª vez barra saldo<=0, mas corrida pode duplicar | markPaid balance check; alvo chave+transação |
| POST /invoices/:id/payments | ADMIN | B | cria Payment; parcial repetido duplica se couber no saldo; corrida check-then-create sem transação | finance.service registerPayment: sem chave/transação; alvo C+B |
| POST /invoices/:id/reopen | ADMIN | B | estorna pagamentos e reabre; 2ª vez republica evento | reopen sem guarda de estado final |
| POST /invoices/:id/charge | ADMIN, MANAGER | B | gera mensagem de cobrança + evento; repetição duplica evento/envio humano | generateCharge sem dedup |

### `health/health.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /health | público | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |

### `identity/identity.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /users | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /users/permissions | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /users/:id | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /users | ADMIN | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /users/:id | ADMIN | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |

### `leads/leads.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /leads | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /leads/search | ADMIN, MANAGER, SALES, VIEWER | A | consulta/computação sem efeito durável conhecido | provar que não persiste; se persistir vira C |
| POST /leads/inbound | ADMIN, MANAGER, SALES | A | upsert contato/conversa, dedup lead aberto | leads.service inbound + uniques |
| GET /leads/:id/opportunities | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /leads/:id/conversations | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /leads/:id | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /leads | ADMIN, MANAGER, SALES | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /leads/:id | ADMIN, MANAGER, SALES | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| POST /leads/:id/qualify | ADMIN, MANAGER, SALES | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /leads/:id/convert | ADMIN, MANAGER, SALES | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| DELETE /leads/:id | ADMIN, MANAGER, SALES | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |

### `lgpd/lgpd.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| POST /lgpd/purge | platform | A | purge por cutoff; repetir retorna zero; cron com lock Redis | lgpd.service deleteMany por deletedAt<=cutoff |

### `opportunities/opportunities.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /opportunities | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /opportunities/search | ADMIN, MANAGER, SALES, VIEWER | A | consulta/computação sem efeito durável conhecido | provar que não persiste; se persistir vira C |
| POST /opportunities/sla/check | ADMIN, MANAGER, SALES | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /opportunities/sla/check-all | ADMIN, MANAGER, SALES, VIEWER | B | varredura SLA + alertas; retry pode realertar | dedup parcial em sla.service; provar |
| GET /opportunities/:id/tasks | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /opportunities/:id/proposals | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /opportunities/:id | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /opportunities | ADMIN, MANAGER, SALES | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /opportunities/:id | ADMIN, MANAGER, SALES | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| POST /opportunities/:id/move | ADMIN, MANAGER, SALES | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /opportunities/:id/won | ADMIN, MANAGER, SALES | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /opportunities/:id/lost | ADMIN, MANAGER, SALES | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| DELETE /opportunities/:id | ADMIN, MANAGER, SALES | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |

### `pipeline/pipeline.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /pipelines | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /pipelines/default | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /pipelines/:id | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /pipelines | ADMIN, MANAGER | C | criação de registro novo | chave de idempotência por tentativa |
| POST /pipelines/:id/stages | ADMIN, MANAGER | C | criação de registro novo | chave de idempotência por tentativa |

### `platform/idempotency.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| POST /platform/idempotency/claim | platform | A | claim Redis SET NX com TTL | redis.service claimIdempotency |
| POST /platform/idempotency/release | platform | A | release da chave; repetir é no-op | redis.service releaseIdempotency |

### `products/products.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /products | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /products/:id | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /products | ADMIN, MANAGER, SALES | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /products/:id | ADMIN, MANAGER, SALES | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| DELETE /products/:id | ADMIN, MANAGER, SALES | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |

### `proposals/proposals.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /proposals | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /proposals/:id | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /proposals/:id/pdf | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /proposals | ...COMMERCIAL | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /proposals/:id | ...COMMERCIAL | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| POST /proposals/:id/submit-approval | ...COMMERCIAL | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /proposals/:id/approve | ADMIN | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /proposals/:id/return | ADMIN | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /proposals/:id/send | ...COMMERCIAL | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /proposals/:id/convert-to-service-order | ...COMMERCIAL | A | converte proposta em OS uma vez | unique proposalId + retorno da OS existente (proposals.service:343) |
| POST /proposals/:tenantSlug/view | ADMIN, MANAGER, SALES, VIEWER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /proposals/:tenantSlug/pdf | ADMIN, MANAGER, SALES, VIEWER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /proposals/:tenantSlug/accept | ADMIN, MANAGER, SALES, VIEWER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /proposals/:tenantSlug/reject | ADMIN, MANAGER, SALES, VIEWER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |

### `reports/reports.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /reports/pipeline | ADMIN, MANAGER, SALES, SUPER_ADMIN | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /reports/lead-conversion | ADMIN, MANAGER, SALES, SUPER_ADMIN | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /reports/revenue | ADMIN, MANAGER, SALES, SUPER_ADMIN | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /reports/sla | ADMIN, MANAGER, SALES, SUPER_ADMIN | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /reports/:kind/export.csv | ADMIN, MANAGER, SALES, SUPER_ADMIN | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |

### `saas/saas.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /saas/tenants | SUPER_ADMIN | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /saas/tenants/:id | SUPER_ADMIN | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /saas/tenants | SUPER_ADMIN | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /saas/tenants/:id/quotas | SUPER_ADMIN | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| PATCH /saas/tenants/:id/status | SUPER_ADMIN | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |

### `service-orders/service-orders.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /service-orders | ADMIN, MANAGER, SALES, SUPPORT, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /service-orders/technicians | ...COMMERCIAL | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /service-orders/:id | ADMIN, MANAGER, SALES, SUPPORT, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /service-orders/:id/pdf | ADMIN, MANAGER, SALES, SUPPORT | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /service-orders/:id/photos | ADMIN, MANAGER, SUPPORT | C | criação de registro novo | chave de idempotência por tentativa |
| GET /service-orders/:id/photos/:filename | ADMIN, MANAGER, SALES, SUPPORT | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /service-orders | ...COMMERCIAL | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /service-orders/:id | ...COMMERCIAL | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| PATCH /service-orders/:id/execution | ADMIN, MANAGER, SUPPORT | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| POST /service-orders/:id/entries | ADMIN, MANAGER, SUPPORT | C | criação de registro novo | chave de idempotência por tentativa |
| POST /service-orders/:id/send-acceptance | ...COMMERCIAL | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /service-orders/:tenantSlug/view | ADMIN, MANAGER, SALES, SUPPORT, VIEWER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /service-orders/:tenantSlug/pdf | ADMIN, MANAGER, SALES, SUPPORT, VIEWER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /service-orders/:tenantSlug/accept | ADMIN, MANAGER, SALES, SUPPORT, VIEWER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |

### `services/services.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /services | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /services/:id | ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /services | ADMIN, MANAGER, SALES | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /services/:id | ADMIN, MANAGER, SALES | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| DELETE /services/:id | ADMIN, MANAGER, SALES | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |

### `sla/sla.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /sla/policies | SUPER_ADMIN, ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| PUT /sla/policies | SUPER_ADMIN, ADMIN, MANAGER | A | substituição absoluta de configuração | mesmo payload = mesmo estado; auditoria E |
| POST /sla/tickets | SUPER_ADMIN, ADMIN, MANAGER, SALES | C | criação de registro novo | chave de idempotência por tentativa |
| GET /sla/panel | SUPER_ADMIN, ADMIN, MANAGER, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /sla/my | SUPER_ADMIN, ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /sla/reports/monthly | SUPER_ADMIN, ADMIN, MANAGER, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /sla/alerts/check | SUPER_ADMIN, ADMIN, MANAGER | B | alertas SLA; retry pode realertar | idem |
| GET /sla/tickets/by-protocol/:protocol | SUPER_ADMIN, ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /sla/tickets/:id | SUPER_ADMIN, ADMIN, MANAGER, SALES, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /sla/tickets/:id/first-response | SUPER_ADMIN, ADMIN, MANAGER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /sla/tickets/:id/diagnosis | SUPER_ADMIN, ADMIN, MANAGER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /sla/tickets/:id/resolve | SUPER_ADMIN, ADMIN, MANAGER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /sla/tickets/:id/pause | SUPER_ADMIN, ADMIN, MANAGER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /sla/tickets/:id/resume | SUPER_ADMIN, ADMIN, MANAGER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /sla/tickets/:id/priority | SUPER_ADMIN, ADMIN, MANAGER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /sla/tickets/:id/assign | SUPER_ADMIN, ADMIN, MANAGER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |
| POST /sla/tickets/:id/cancel | SUPER_ADMIN, ADMIN, MANAGER | B | transição/efeito colateral; repetição deve convergir ou barrar | máquina de estados não provada rota a rota |

### `tasks/tasks.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /tasks | ADMIN, MANAGER, SALES, SUPPORT, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /tasks/:id | ADMIN, MANAGER, SALES, SUPPORT, VIEWER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /tasks | ADMIN, MANAGER, SALES | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /tasks/:id | ADMIN, MANAGER, SALES | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| DELETE /tasks/:id | ADMIN, MANAGER, SALES | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |

### `webhook-subscriptions/webhook-subscriptions.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| GET /webhook-subscriptions | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| GET /webhook-subscriptions/:id | ADMIN, MANAGER | A | leitura/exportação sem efeito durável | GET; sem escrita (auditoria de leitura, se houver, é E) |
| POST /webhook-subscriptions | ADMIN, MANAGER | C | criação de registro novo | chave de idempotência por tentativa |
| PATCH /webhook-subscriptions/:id | ADMIN, MANAGER | A | atualização de campos com valores absolutos | mesmo payload = mesmo estado; atenção a incrementos/append no service |
| DELETE /webhook-subscriptions/:id | ADMIN, MANAGER | A | remoção/soft-delete; 2ª vez 404 ou no-op | efeito idempotente; resposta pode diferir |

### `webhooks/webhooks.controller.ts`
| Rota | Papel | Classe | Efeito / risco | Evidência ou alvo |
|---|---|---|---|---|
| POST /webhooks/chatwoot | público | B | webhook legado: retry cria lead novo; conversa estoura P2002 sem tratamento | webhooks.service handleChatwoot sem dedup; caminho novo é /leads/inbound |
| POST /webhooks/n8n | público | B | inbound n8n; dedup depende do payload | alvo event id obrigatório |

## Operações não-HTTP críticas

| Operação | Classe | Estado hoje / alvo |
|---|---|---|
| Webhook Chatwoot caminho novo (/leads/inbound, /conversations/sync) | B | mensagem unique+catch P2002; lead/contato race find-then-create e nota/evento republicados no replay |
| Webhook legado /webhooks/chatwoot | B | sem dedup: lead por retry; aposentar ou deduplicar na fatia 2 |
| Workflow n8n lead-inbound / sync-conversation | B | dedup depende do payload; exigir event id/fato de domínio e provar retry |
| Cron lgpd-purge (`POST /lgpd/purge`) | A | deleteMany por cutoff, cron com lock Redis; repetir retorna zero |
| Cron opportunity-sla-check / SLA alerts | B | dedup parcial (dayKey); provar que retry não realerta |
| Cron recebimentos (dailyReceivableAlerts) | B | sem marcador: cada rodada realerta no Telegram; ledger por invoice+dia |
| Fila offline app do técnico (transição/checklist) | A | FieldSyncOperation com chave+hash+resultado; estender a foto/assinatura |
| Upload foto/assinatura de campo | B | retry pode duplicar objeto no MinIO; chave obrigatória + storageKey determinística |
| Notificação Telegram (agendamento, recebimentos, SLA, segurança) | B | envio direto sem ledger; outbox + ledger, unknown sem reenvio automático |
| Cobrança ao cliente (mensagem gerada, envio humano) | D/B | reenvio intencional é ação nova (D); duplo clique da mesma tentativa é C |
| PIX (futuro QR/txid) | B | txid determinístico do recebível desde o nascimento |
| Webhook de saída (assinaturas) | B | dispatch fora do outbox hoje; event_id estável + ledger de entrega |
| Workers/outbox (RabbitMQ) | B | claim Redis sem fingerprint; publish aleatório; fatia 0 corrige |
| Importação bulk | B | job id + hash do arquivo + upsert por chave natural; retry não duplica |
| Exportação bulk/CSV/PDF | D | arquivo novo por tentativa; chave curta contra clique duplo |
| Deploy/migration/blocos VPS | A | SHA fixado, migrate+re-grant repetíveis, rollback provado; backup novo por rodada é D |
| Backup/rotação de segredo | D | artefato/segredo novo por desenho; reexecução não deixa sistema meio trocado |
| Auditoria, apontamentos, mensagens, fotos (registro) | E | append-only com client_mutation_id unique; correção é novo lançamento |
| Login/refresh/logout/reset/MFA | D | replay é vulnerabilidade; lockout e revogação já existem, sem chave |

## Plano em fatias (ordenado por risco)

### Fatia 0 — correções prévias (a classe A atual é o elo fraco)
Claim de plataforma sem `tenantId` do corpo (tenant da credencial), release
só pelo dono (fencing), outbox com `event_id` determinístico, dois flushers
simultâneos sem duplicar publicação/webhook.
**Pronto:** testes de repetição/concorrência acima verdes; acesso negado
direto na API provado.

**Implementação (PR da fatia 0, sobre a main `4cd72fade7e5`):**
- Claim/release: tenant vem do contexto da credencial (`x-tenant-id`
  resolvido pelo `TenantMiddleware`, amarrado ao principal pelo
  `JwtAuthGuard`, existência provada no banco no controller). Corpo com
  `tenantId` divergente = 403; sem contexto = 403 (fail-closed); o campo
  legado no corpo é aceito só para rollout e nunca é fonte do tenant.
  Limite provado: o `API_TOKEN` atual é de plataforma, sem tenant
  embutido — quem detém o token ainda escolhe o header. Credencial
  escopada por tenant (token por tenant com hash no banco) fica como
  decisão para a fatia 1/2; sem ela, "tenant da credencial" é o contexto
  autenticado, não um vínculo criptográfico token↔tenant.
- Fencing: claim grava `ownerToken` aleatório (valor no Redis) e devolve
  só a quem claimou; release é compare-and-delete atômico (Lua) e exige
  o token — outro dono = 403 e nada apaga; repetir release = no-op
  (`already-released`). Chave legada pré-fatia-0 (valor `1`, sem dono)
  não é liberável por ninguém até expirar (TTL 7 dias): deploy de API e
  workers juntos, idealmente com fila drenada.
- Outbox: `event_id` determinístico (`sha256(tenant:tipo:fato)`) para
  fatos únicos por construção (criações, qualified/converted/deleted,
  won/lost, invoice.created/approved, message.received, run
  created/decided, sla.breached com `stageEnteredAt`); publish repetido
  do mesmo fato cai no unique, não cria linha nem dispara webhook de
  novo, e o envelope/webhook carregam `eventId`/`X-Inova-Event-Id`
  estáveis. Chamador pode passar `options.idempotencyKey` explícita.
  Limite provado: evento repetível sem versão do fato (`lead.updated`,
  `opportunity.stage.changed`, `conversation.resolved`,
  `invoice.reopened/charge_generated/receivable_alert`,
  `ai.assist.requested`) não deriva — payload idêntico pode ser fato
  novo legítimo; segue aleatório até ganhar versão do fato (fatia 1/2).
- Flush: claim atômico da linha (`UPDATE ... WHERE published_at IS
  NULL`) antes de publicar; dois flushers simultâneos publicam uma vez
  só, e falha de publicação devolve a linha a pendente. Limite: crash
  entre claim e publish marca como publicado sem publicar (janela
  pequena, sem lease) — lease/ledger de envio é fatia 2.
- Provas: HTTP direto no controller (sem credencial 401, JWT humano 401,
  sem tenant 403, corpo divergente 403, tenant inexistente 403, release
  de outro dono 403), fencing no Redis/memória e nos workers, publish
  repetido/simultâneo e flush concorrente no `EventsService`.

### Fatia 1 — núcleo + financeiro/OS/agendamento (piloto provando o desenho)
Tabela `idempotency_records` com RLS na migration; rotas:
`POST /invoices/:id/payments`, `/pay`, `/reopen`, `/charge`, `POST /payments`,
`POST /service-orders`, `POST /calendar/events`, confirm/reject de evento,
`POST /calendar/public/booking-requests` (público, TTL curto).
Pagamento parcial passa a ser transacional com chave: retry não duplica,
corrida não estoura saldo.
**Pronto:** repetição sequencial e 20× paralela = um efeito; fingerprint
divergente 422; outro tenant/ator independente; replay após rebaixamento
negado; kill após commit replaya sem duplicar; lease+zumbi rejeitado;
expiração por relógio controlado; RLS entre tenants em Postgres real.

**Implementação (PR da fatia 1, sobre a main `5e4aafe24f72`):**
- Núcleo `backend/src/idempotency`: tabela `idempotency_records` com RLS
  `ENABLE`+`FORCE` + política `tenant_isolation` + grants mínimos na
  mesma migration (`20261227010000_idempotency_records`, aditiva e
  repetível). Escopo `tenant + actor_type + actor_id + operation_id +
  chave` unique; fingerprint HMAC canonicalizado (pepper dedicado
  `IDEMPOTENCY_FINGERPRINT_PEPPER` ou derivado do `JWT_SECRET`);
  divergente = 422 sem executar. Claim + domínio + outbox na mesma
  transação: concorrência arbitrada pelo INSERT unique, perdedor espera
  o commit e replaya (20× paralela = 1 efeito, provado em Postgres
  real); `in_progress` com lease vigente = 409 + `Retry-After`, lease
  vencido = takeover com fencing por `owner_token`. TTL 7 dias
  autenticado, 48h público; expirado executa de novo. Erro
  determinístico faz rollback do claim (chave liberada, retry refalha
  igual). Replay relê o recurso sob autorização atual (papel/ativo do
  banco; rebaixado/desativado = 403), recurso sumido = 410, header
  `Idempotency-Replayed: true`. Snapshot só com metadado sem PII
  (cobrança/booking); nunca segredo/token.
- Rotas ligadas: `POST /invoices/:id/payments`, `/pay`, `/reopen`,
  `/charge`, `POST /payments` (billing, com fatura do tenant validada),
  `POST /service-orders`, `POST /calendar/events`,
  `POST /calendar/events/:id/confirm|reject`,
  `POST /calendar/public/booking-requests` (público, TTL 48h, replay
  genérico sem PII, Telegram só no executor). Pagamento parcial/quitar
  com lock da fatura: corrida com chaves distintas ou sem chave nunca
  excede o saldo. Evento de pagamento com fato determinístico
  (`paymentId`); reabertura sem pagamento concluído não republica.
  Booking/evento com lock advisory por WhatsApp+slot/técnico:
  concorrente não duplica contato+lead+evento nem duplo agendamento.
- **Rollout (limite honesto):** o frontend ainda não gera
  `Idempotency-Key`; sem a chave a operação executa transacionalmente
  (corrida fechada por lock), mas sem dedup de retry. Quando CRM,
  slatec e página pública enviarem a chave por tentativa, ligar
  `IDEMPOTENCY_REQUIRE_KEY=true` torna a ausência 400 fail-closed
  (classe C). Até lá, "obrigatória" não está declarada pronta.
- **Frontend (chave por tentativa, PR sobre a main `d5df4dbdab8a`):**
  o cliente HTTP único (`frontend/lib/api.ts`, usado por CRM, slatec e
  página pública `/agendar`) anexa `Idempotency-Key` UUID v4 em todas
  as rotas da fatia 1 — `POST /invoices/:id/payments|pay|reopen|charge`,
  `POST /payments`, `POST /service-orders`, `POST /calendar/events`,
  `POST /calendar/events/:id/confirm|reject` e
  `POST /calendar/public/booking-requests` — sem regra nova no
  frontend (`frontend/lib/idempotency.ts` só gera/repete a chave).
  A chave nasce da intenção (rota + payload canonicalizado): clique
  duplo simultâneo vira uma requisição só, retry após falha reutiliza
  a mesma chave, payload editado ou ação após sucesso ganha chave
  nova, e tentativa abandonada expira em 15 min para não bloquear
  ação intencional posterior (ex.: cobrar de novo). A tentativa
  persiste no `sessionStorage` da aba só como hash da assinatura
  (sem payload/PII), sobrevivendo a reload na mesma aba. Limites:
  outra aba/aparelho gera chave própria (quem segura é o lock/guarda
  do backend), retry após a janela de 15 min é intenção nova, e
  `POST /payments` ainda não tem tela — a rota já está coberta no
  cliente para quando tiver. `IDEMPOTENCY_REQUIRE_KEY` **não** foi
  ligado neste PR: ligar é passo separado, após deploy deste frontend
  e conferência em produção de que as três superfícies enviam a
  chave. Provas: `frontend/lib/idempotency.test.ts` (rotas, UUID,
  retry/edição/sucesso/expiração/persistência sem PII) e
  `frontend/lib/api.test.ts` (header nas rotas, booking público e
  `POST /payments`, retry com a mesma chave, chave nova após
  sucesso/edição, clique duplo = 1 requisição, rota fora da fatia 1
  sem chave).
- Provas: integração em Postgres real como `crm_app`
  (`RUN_IDEMPOTENCY_INTEGRATION=1`): repetição sequencial e 20×
  paralela, 422 divergente, outro ator/tenant independente, replay
  negado após rebaixamento/desativação, parcial concorrente sem
  exceder saldo, quitar em corrida, cobrança/reabertura sem republicar,
  OS/evento/confirm/booking sem duplicar, RLS entre tenants e sem
  contexto, lease/takeover e expiração por relógio controlado.
  Kill após commit = replay sem duplicar por construção (claim e
  efeito commitam juntos); não há janela de crash entre os dois.

### Fatia 2 — webhooks, jobs e notificações

**Fatia 2a (esta entrega, sobre main `6f17324`):** lease/fencing no flush
do outbox (claim não é publicação: crash entre claim e publish recupera
por lease expirado, publish `false`/backpressure não marca publicado,
zumbi não sobrescreve quem assumiu; at-least-once com `messageId` =
event_id); dedup de webhook de entrada em tabela própria
`webhook_inbound_events` com RLS (`unique(tenant, provedor, event_id)`,
claim com lease, duplicado completed não reexecuta, processing vigente
409, falha libera o claim) para Chatwoot legado com ID do provedor
(`conversation_created:<id>`, `message_created:<id>`, P2002 de conversa
convergente) e n8n quando `eventId` presente; ledger de entrega do
webhook de saída `webhook_deliveries` com RLS (por assinatura +
event_id: `sent` nunca reenvia, `failed`/`unknown` reenviam o mesmo
`X-Inova-Event-Id`, timeout ambíguo = `unknown`); alerta de
recebimentos com chave determinística fatura+dia(SP)+estado+saldo
(retry de cron/manual no mesmo dia não realerta no Telegram nem
republica evento; saldo/estado novo ou dia seguinte alerta). SLA já
deduplica por unique `sla_events_alert_dedup_key` (agora também no
schema Prisma, alinhado à migration existente).
**Pronto (2a):** testes de repetição/concorrência/lease/zumbi e acesso
negado (assinatura inválida sem claim, RLS entre tenants e sem contexto
em Postgres real) verdes.

**Fatia 2b (esta entrega, sobre main `abd1ea5`):** ledger de
notificações Telegram `notification_deliveries` com RLS desde o
nascimento (mesma migration, `ENABLE+FORCE`, policy por
`app.tenant_id`, unique tenant+canal+chave): claim antes do envio com
lease/fencing, `sent` nunca reenvia, `unknown` (timeout ambíguo ou
claim expirado sem conclusão) nunca reenvia automaticamente, `failed`
reenvia no sweep até 5 tentativas; ligados booking público (chave por
evento da agenda), alerta SLA (chave ticket+tipo+marco, sweep no cron)
e digest de recebimentos (chave do conjunto do dia). O texto fica
gravado para retry (conteúdo já presente no domínio/outbox do tenant,
protegido por RLS; expurgo/retenção é fatia 3b). Webhook legado
Chatwoot: mensagem nova da mesma conversa não cria lead novo (chave
determinística da conversa; sem `conversation.id` segue como antes,
limite documentado). Caminho novo Chatwoot: `/leads/inbound` com
`messageId` é reivindicado uma vez (replay devolve o lead sem
republicar nota/evento; nota deduplicada por messageId), sync de
conversa só publica `conversation.resolved` na transição, corrida
find-then-create converge no P2002 e backfill trata P2002 como
skipped. Webhook de saída ganha retry agendado a partir do ledger +
outbox (mesmo `X-Inova-Event-Id`, teto de 8 tentativas, sem linha no
outbox não reenvia). Event id obrigatório vira opt-in por ambiente
(`WEBHOOK_N8N_REQUIRE_EVENT_ID`, `WEBHOOK_CHATWOOT_REQUIRE_EVENT_ID`,
default desligado/compatível): ligar só depois de confirmar que os
workflows/remetente sempre mandam o ID.
**Pronto (2b):** integração em Postgres real como `crm_app`
(`fatia2b.integration.spec.ts`, gated): ledger sent/unknown/failed+
sweep, RLS entre tenants e sem contexto (delegate recusa fail-closed),
inbound duplicado sem duplicar lead/nota, retry de webhook de saída
com o mesmo event_id e `sent` sem reenvio; migration aplicada 2×
(idempotente) com RLS/policies conferidas.

### Fatia 3 — criações restantes (classe C) e transições (classe B)

**Fatia 3 parcial (esta entrega):** `executeCreate` genérico sobre o
núcleo `idempotency_records` (claim+criação na mesma transação, replay
relendo o recurso sob autorização atual, 422 em fingerprint
divergente, 409+Retry-After em andamento) ligado em leads, contatos,
empresas, oportunidades, propostas, contratos, tarefas,
produtos/serviços, usuários, pipelines/estágios, blueprint,
custom-fields, conversas, faturas, webhook-subscriptions, SLA
tickets, agentes de IA (run), bulk import/export (classe D, chave
curta), apontamento e foto de OS. Controllers passam
`Idempotency-Key` + ator; frontend estende a chave por tentativa às
rotas ligadas (upload de foto assina rota+nome/tamanho/tipo, nunca o
conteúdo). Transições classe B reforçadas com update condicional/
lock de linha: lead qualify/convert/remove, oportunidade
update/move/won/lost/remove/SLA, proposta submit/approve/return/
send (fencing)/aceite-recusa público, fatura approve, decisão de
agente IA, transições SLA serializadas por ticket. Mudança de
comportamento: falha em bulk import/export não cria mais job
`FAILED` (rollback da transação, erro propaga). Sem chave, por
rollout, a criação roda transacional sem dedup de retry;
`IDEMPOTENCY_REQUIRE_KEY` segue desligado neste PR.
**Pronto (3 parcial):** unidade do `executeCreate` (repetição, 422,
ator/tenant independentes, sem chave), frontend (rotas ligadas e
reenvio com token fora), integração Postgres real (contato repetido
sequencial e 10× paralelo = um efeito, aprovação de proposta em
corrida = uma auditoria, bulk import repetido sem duplicar linhas).

**Fatia 3b/4 (esta entrega, sobre main `7dadbc99b97c`):** maior
subconjunto coerente e seguro do restante, sem migration nova (nenhuma
tabela nasce; RLS existente das tabelas tocadas é a barreira) e sem
enfraquecer auth/permissões:
- **Fatia 4 — upload foto/assinatura do slatec:** intenção de upload
  com chave persistente por 7 dias no aparelho (`localStorage`, só
  metadado: evento+tipo+fingerprint do arquivo/desenho; sucesso encerra,
  arquivo/desenho novo gera chave nova, expiração de 7 dias gera chave
  nova). Backend (`uploadPhoto`/`uploadSignature`) deduplica pela
  `field_sync_operations` unique(tenant,chave) com fingerprint incluindo
  hash do conteúdo: mesma chave+mesmo conteúdo = replay do resultado sem
  duplicar foto/storage/auditoria (chave de storage determinística na
  corrida); mesma chave+outro conteúdo/ator/atendimento = 409 sem
  sobrescrever; autorização (papel do banco + dono) é conferida antes
  do replay. Sem chave, comportamento anterior (legado). Limite honesto:
  o blob ainda não entra em fila offline (IndexedDB) — sem rede o envio
  segue bloqueado com aviso e o arquivo/desenho fica na tela; a chave
  cobre retry/sync tardio quando o técnico reenvia, inclusive dias
  depois. Fila de blobs com flush automático é desenho próprio (quota,
  ordem assinatura→conclusão, teste em aparelho).
- **Retenção/expurgo (ledger e registros):** cron LGPD limpa o texto de
  `notification_deliveries` terminais (`sent|unknown|failed`) mais
  antigas que `RETENTION_NOTIFICATION_TEXT_DAYS` (padrão 30; retry só
  usa texto na janela de 24h e sweep ignora texto expurgado), expurga
  `idempotency_records` expirados e `field_sync_operations` mais antigas
  que `RETENTION_FIELD_SYNC_DAYS` (padrão 30, acima da janela de 7 dias
  da chave). Tudo por tenant via `withTenant` (RLS); repetir o expurgo
  é no-op.
- **ai-toolbelt `assist-async`:** com `Idempotency-Key` da tentativa, o
  fato `ai.assist.requested` do outbox é determinístico
  (tenant+ator+chave) e retry não enfileira outro assist nem republica
  webhook (`duplicate: true` na resposta); frontend gera a chave nessa
  rota. `kind` inválido vira 400 (antes enfileirava qualquer valor).
  `qualify` já é transição guardada do lead (fatia 3); sugestões
  síncronas (summarize/reply/next-step) seguem classe D por desenho
  (nova chamada = nova sugestão/custo, decisão do usuário).
- **Refresh token — corrida segura:** rotação atômica já existia;
  agora o perdedor de uma corrida de refresh (token rotacionado há
  instantes, janela `REFRESH_REUSE_GRACE_MS` padrão 60s) recebe 401
  **sem** revogar a sessão nova do vencedor, sem bumpar `tokenVersion`
  e sem emitir token novo a partir do velho. Reuso fora da janela
  continua matando todas as sessões (detecção de roubo inalterada).
**Pronto (3b/4):** testes de repetição foto/assinatura (mesma chave,
chave nova, 409 divergente, outro técnico 403), fila/intenção no
frontend (retry após dias, intenção nova, sucesso, expiração 7d),
expurgo repetido no-op, assist-async duplicado e refresh em corrida vs
reuso tardio — unidade + CI do PR.

**Fatia 5 — reenvio com token (esta entrega, sobre main `48abc75fa2bc`):**
`POST /proposals/:id/send` (`proposal.send`),
`POST /service-orders/:id/send-acceptance`
(`service-order.send-acceptance`) e
`POST /calendar/events/:id/field/client-link` (`field.client-link.create`)
ligados ao núcleo `idempotency_records` existente (sem migration nova;
RLS da tabela e das tabelas de domínio é a barreira). Desenho que
resolve o bloqueio anterior sem guardar segredo: o token cru continua
aparecendo uma única vez e **nunca** vai para snapshot (snapshot guarda
só a validade); retry/clique duplo da mesma tentativa **não rotaciona**
o token — o link já entregue segue válido, sem nova auditoria e sem
revogar o link do cliente (spec 049) — e o replay devolve o estado
atual com token `null` + `idempotencyReplayed: true` + header
`Idempotency-Replayed`. Quem perdeu a resposta gera link novo com
tentativa nova (chave nova = reenvio intencional classe D, rotaciona e
invalida o anterior, como antes). Mesma chave com outro recurso/
validade = 422; replay reautoriza pelo papel atual no banco
(rebaixamento nega); replay após revogação do link do cliente não
recria link; recurso sumido = 410. OS ganhou o fencing por hash que a
proposta já tinha (corrida entre tentativas diferentes não sobrescreve
o token em silêncio: perdedor recebe 409). Frontend gera a chave nessas
três rotas e avisa na tela quando o replay vem sem token. Como
`IDEMPOTENCY_REQUIRE_KEY` já está ligado em produção, backend e
frontend vão no mesmo PR/deploy.
**Pronto (5):** repetição sem rotação/revogação/auditoria nova, chave
nova rotacionando, 422 divergente, replay negado após rebaixamento,
snapshot sem token — unidade (fake stateful de `idempotency_records`)
+ frontend (rotas) + CI do PR. Corrida real entre tentativas continua
arbitrada pelo INSERT unique + fencing, provados nas fatias 1/3 em
Postgres real; sem tabela nova, sem prova RLS nova a fazer.

**Restante documentado (não nesta entrega, com motivo):** onboard de
tenant e `POST /auth/register` (claim não cabe antes de o tenant
existir por FK/RLS; unique de slug/e-mail barra duplicado com 409, sem
replay — exige saga desenhada e decisão sobre o que o replay devolve
sem vazar existência de tenant/e-mail); fila offline de blobs
foto/assinatura (IndexedDB: quota, ordem assinatura→conclusão e teste
em aparelho são desenho próprio); OAuth/sync de calendário (código
OAuth é de uso único no provedor e o sync já converge por
`unique(tenant,provider,externalId)`; replay de exchange exige provar
a semântica do provedor); alerta Telegram de segurança (sem
tenant/contexto para ledger RLS; segue cooldown em memória — dedup
durável pede claim Redis com ciclo de vida próprio no interceptor
global); WhatsApp/e-mail (sem envio direto equivalente hoje; ledger
pronto para reuso quando o canal existir); PIX futuro com `txid`
determinístico desde o nascimento; registro durável completo de
execução dos crons lgpd/sla (cron é platform-wide sem tenant: tabela
nova exige desenho de RLS/isolamento próprio para não vazar linha de
plataforma entre tenants — locks Redis + dedups de domínio existentes
seguem valendo); ligar
`WEBHOOK_N8N_REQUIRE_EVENT_ID`/`WEBHOOK_CHATWOOT_REQUIRE_EVENT_ID`
somente após prova de que o remetente sempre manda o ID
(`IDEMPOTENCY_REQUIRE_KEY` já ligado em produção).

## Critério de pronto geral

Nenhuma rota é declarada idempotente sem teste de repetição (TDD: teste
falhando primeiro) e evidência real (EDD). Matriz é documento vivo: rota
nova nasce classificada na spec ou no PR que a cria, com `operation_id`
estável. Sem regra no frontend, sem exceção de permissão fora do backend.

## Fora de escopo nesta etapa

Implementação, PR de código, merge e deploy. Versionar esta spec via PR é o
passo seguinte, com aprovação de Carlos; a implementação segue as fatias,
cada uma com aprovação própria.
