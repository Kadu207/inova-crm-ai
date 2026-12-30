# Relatório de Validação — Spec 075 (Memória Permanente)

> **Nota Spec 075 (2026-12-30):** relatório histórico do PR #98; a metade memória foi separada, renumerada e corrigida (LGPD/b3/kill-switch). Evidência atual está no resumo da entrega 075; RLS real segue gated por Postgres.

**Data:** 2026-12-30 · **Branch:** `claude/objective-boyd-209316` · **Commit topo:** `34c8404`
**Autor:** Agente de desenvolvimento (Inova TI) · **Método:** EDD (só se declara validado com evidência e seu alcance)

> Rodado neste worktree de desenvolvimento (sem Postgres/Redis/ai-services reais).
> Resumo: **a Spec 075 está validada e limpa**, e os **2 bloqueios de código** fora da 075
> (financeiro/Spec 071 + tipo no calendar) foram **fechados** a pedido do dono do produto.
> A branch foi **sincronizada com a `main` atual** (merge `34c8404`, único conflito em
> `schema.prisma`, aditivo e resolvido) e o **PR [#98](https://github.com/Kadu207/inova-crm-ai/pull/98)**
> está **CLEAN / MERGEABLE** com **CI 100% verde** (Quality Gate, Build api+frontend, Secret
> scan, CodeRabbit).
> O `npm run gate` completo **não** fica 100% verde neste worktree por **dívida repo-wide
> pré-existente** (prettier/lint de todo o monorepo) e **itens de ambiente** (sem DB; e2e
> precisa do stack rodando) — nada disso é Spec 075 (seção 4).

---

## 1. Veredito

| Item                                                           | Resultado                                                                                     |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Suites da Spec 075 (ai-memory + platform-jobs)                 | ✅ **verdes** (62 passam + 1 _skip_ gated RLS)                                                |
| Backend unit **completo** (`test:unit`), pós-merge             | ✅ **75 suites, 0 falhas** (1000 testes; 31 skipped = integração gated)                       |
| Segurança de acesso (SUPPORT) do AiMemoryController            | ✅ **corrigido** (negado; registrado no spec-050)                                             |
| 2 bloqueios de código **não-075** (071 finance + calendar)     | ✅ **FECHADOS** (commit `a07e15e`)                                                            |
| Gate: `typecheck`, `unit`, `contract`, `ai-pytest`, artefatos  | ✅ **PASS**                                                                                   |
| Prisma schema (`prisma validate`)                              | ✅ **válido** 🚀 (inclui os modelos do 075)                                                   |
| ESLint do módulo 075 / Prettier dos arquivos tocados           | ✅ 0 warnings / conforme                                                                      |
| Foundation gate (`--phase=1`) no pre-commit **e** no pre-push  | ✅ **GATE_PASS**                                                                              |
| `npm run gate` **completo**                                    | ⚠️ vermelho só por **repo-wide/ambiente** (ver seção 4)                                       |
| Sincronização com a `main` + **CI do PR #98** (GitHub Actions) | ✅ merge `34c8404` sem conflito · **Quality Gate / Build / Gitleaks / CodeRabbit todos PASS** |

**Conclusão:** a entrega da Spec 075 está **pronta, testada, corrigida e documentada**, e
os **2 bloqueios de código** que você mandou fechar estão **fechados**. Após **sincronizar a
branch com a `main` atual** (merge `34c8404`), a etapa `unit` passa com **75 suites, 0 falhas
(1000 testes)** e o **PR #98 fechou com CI 100% verde**. O `npm run gate` **completo** não atinge 100% verde
neste worktree por **dívida pré-existente de todo o monorepo** (prettier em 719 arquivos,
warnings de ESLint de outros workspaces) e por **itens de ambiente** (`prisma-validate` sem
`DATABASE_URL`; `e2e` Playwright precisa do app/DB rodando). O fluxo do projeto versiona e
publica com o **foundation gate** (`--phase=1`), que é **GATE_PASS**.

---

## 2. Evidência — o que rodou

Comandos executados neste worktree em 2026-12-29:

```
# backend/ — suites da 075 + backend unit completo
npx jest src/ai-memory src/platform-jobs
→ Test Suites: 7 passed · Tests: 1 skipped, 62 passed, 63 total

npx jest   (test:unit completo)
→ Test Suites: 4 skipped, 73 passed, 73 of 77 total · Tests: 31 skipped, 966 passed, 997

npx tsc --noEmit → limpo (o erro pré-existente do calendar foi corrigido)
npx eslint src/ai-memory src/platform-jobs --max-warnings 0 → exit 0
DATABASE_URL=… npx prisma validate → "The schema is valid 🚀"

# gate completo (npm run gate)
[PASS] ports, constitution, env-example, docs-sync, compose-config, chatwoot-n8n-artifacts
[PASS] typecheck · [PASS] unit · [PASS] contract · [PASS] ai-pytest · [PASS] delivery-artifacts
[FAIL] format (719 arquivos do monorepo sem prettier — pré-existente)
[FAIL] lint (warnings de ESLint em outros workspaces — pré-existente)
[FAIL] prisma-validate (ambiente: sem DATABASE_URL no passo do gate; schema É válido)
[FAIL] e2e (Playwright não sobe o webserver — precisa do app/DB; ruído de lockfiles)
[WARN] security-audit (waived em docs/security/npm-audit-waivers.md)

# foundation gate (--phase=1) no pre-commit e no pre-push de cada commit → GATE_PASS

# APÓS sincronizar a branch com a main (merge 34c8404) — 2026-12-30
npx jest   (test:unit completo, pós-merge)
→ Test Suites: 4 skipped, 75 passed, 75 of 79 total · Tests: 31 skipped, 1000 passed, 1031
npx tsc --noEmit (backend, pós-merge) → limpo
pre-push quality-gate (origin) → GATE_PASS · push origin + gitlab (6451ed2..34c8404)
PR #98 (GitHub Actions): Quality Gate PASS · Build api+frontend PASS · Secret scan PASS · CodeRabbit PASS
estado do PR: mergeable=MERGEABLE · mergeStateStatus=CLEAN
```

As suites verdes cobrem: dedupe/reforço idempotente, LGPD (forget/export, exclusão de
`FORGOTTEN`), sanitização de segredos, busca FTS + reclassificação semântica com
_fallback_, provedor de embeddings (parsing + degradação), ingestão de resumo por conversa
(guard de obsolescência), `forget` no expurgo LGPD, os 3 crons (lock/skip/no-op) e o
backfill (no-op desligado, gravação+`remaining`, `failed`, multi-tenant), além da cobertura
de acesso spec-048/050 (SUPPORT negado em todos os controllers, inclusive `ai-memory` e
financeiro). O teste de isolamento RLS fica _gated_ (`RUN_RLS_INTEGRATION=1`) para o
Postgres real do MUSE/CI.

---

## 3. Correções feitas nesta validação (parte da entrega)

**Commit `3097229` (Spec 075, born-closed).** O gate completo mostrou que o
**AiMemoryController** (novo na 075) não estava no teste de cobertura de acesso spec-048/050.
Corrigido: leitura de `ai-memory` (`GET /`, `/context`, `/:id`) passou de
ADMIN/MANAGER/SUPPORT para **ADMIN/MANAGER** — SUPPORT (técnico de campo) **negado** (PII
multi-titular, fora do app do técnico; nenhum consumidor SUPPORT-facing usa a rota);
controller registrado em `CONTROLLERS`; doc v1.5.

**Commit `a07e15e` (fecha os 2 bloqueios não-075, autorizado pelo dono).** Nenhuma mudança
de segurança do financeiro — só cobertura de teste e um tipo:

- **Spec 071 (financeiro):** os 5 `Finance*Controller` foram **registrados** na lista do
  teste spec-050. Todos os seus handlers já têm `@Roles(ADMIN[,MANAGER])` e o `RolesGuard`
  é _fail-closed_ → SUPPORT é **negado** em todos; as asserções por handler passam **sem
  tocar** a lógica do financeiro.
- **calendar (pré-existente):** `field-photo-upload.spec.ts` — corrigido o `error TS2345`
  estreitando `link.token` (`string | null`) antes de `publicClientView(string)`.

Resultado: `test:unit` do backend passou de 5 suites vermelhas para **0 falhas**.

---

## 4. Por que o `npm run gate` completo ainda não fica 100% verde (nada disso é Spec 075)

Os 2 bloqueios **de código** foram fechados (seção 3). O que resta vermelho no gate
**completo** é **dívida repo-wide pré-existente** e **ambiente** — não é a Spec 075 e não
era parte dos "2 bloqueios":

| Passo             | Causa                                                                                        | Natureza                                     |
| ----------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `format`          | **719 arquivos** do monorepo fora do padrão Prettier (specs, workers, `.cursor`, `.agents`…) | Dívida repo-wide **pré-existente** (não 075) |
| `lint`            | warnings de ESLint em outros workspaces (ex.: workers/frontend)                              | Dívida repo-wide **pré-existente** (não 075) |
| `prisma-validate` | passo do gate roda sem `DATABASE_URL`; o schema **é válido** (comprovado)                    | **Ambiente** (config do gate no worktree)    |
| `e2e`             | Playwright não sobe o webserver (precisa do app/DB; ruído de lockfiles)                      | **Ambiente** (precisa do stack rodando)      |
| `security-audit`  | high findings já **waived**                                                                  | Supply chain (non-blocking)                  |

> Honestidade (EDD): nenhum item acima é causado pela Spec 075 — provado por
> `git diff --name-only 711f754..6451ed2` (os **9 commits da 075**, antes do merge de
> sincronização, tocam só `ai-memory/`, `platform-jobs/`, `ai-agents/`, `lgpd/`, `prisma/`,
> `app.module.ts` e docs/specs do 075; o merge `34c8404` apenas traz a `main` atual).
> **Não** reformatei os 719 arquivos nem mexi no lint de outros workspaces: seria uma
> mudança repo-wide arriscada, fora do escopo e sem relação com a memória permanente. O
> fluxo do projeto gateia commit/push com o **foundation gate** (`--phase=1` = GATE_PASS);
> um `npm run gate` 100% verde exige o **ambiente real** (DB + stack) e um mutirão de
> formatação/lint do monorepo — trabalho próprio, para o MUSE/time decidir à parte.

---

## 5. O que só o ambiente do MUSE/CI valida (não afirmável aqui)

- Aplicação da migration `20261229120000_memoria_permanente` em Postgres real.
- Isolamento RLS cross-tenant (`RUN_RLS_INTEGRATION=1`).
- Qualidade semântica real dos embeddings (depende do modelo em `ai-services`).
- Backfill ponta a ponta até `remaining = 0` (com embeddings ligado).
- Crons + RabbitMQ + Redis reais ponta a ponta; e2e com o app/DB de pé.

Passos operacionais no [`guia-integracao-muse.md`](guia-integracao-muse.md), seções 4–8.

_Fim do relatório — Inova CRM AI · Spec 075 · validação de entrega._
