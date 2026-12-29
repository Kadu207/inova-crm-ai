# Relatório de Validação — Spec 072 (Memória Permanente)

**Data:** 2026-12-29 · **Branch:** `claude/objective-boyd-209316` · **Commit topo:** `3097229`
**Autor:** Agente de desenvolvimento (Inova TI) · **Método:** EDD (só se declara validado com evidência e seu alcance)

> Rodado neste worktree de desenvolvimento (sem Postgres/Redis/ai-services reais).
> Resumo: **a Spec 072 está validada e limpa**; o _gate_ completo do projeto tem
> bloqueios **pré-existentes, fora da Spec 072**, listados na seção 4 com dono claro.

---

## 1. Veredito

| Item                                                | Resultado                                                 |
| --------------------------------------------------- | --------------------------------------------------------- |
| Suites da Spec 072 (ai-memory + platform-jobs)      | ✅ **verdes** (62 passam + 1 _skip_ gated RLS)            |
| Segurança de acesso (SUPPORT) do AiMemoryController | ✅ **corrigido e verde** (negado; registrado no spec-050) |
| Typecheck (tsc) do módulo 072                       | ✅ limpo                                                  |
| ESLint do módulo 072                                | ✅ 0 warnings                                             |
| Prettier (arquivos tocados)                         | ✅ conforme                                               |
| Pre-commit gate (foundation, `--phase=1`)           | ✅ **GATE_PASS** (commit `3097229`, 77 s)                 |
| Gate completo do projeto (`npm run gate`)           | ⚠️ **vermelho por itens NÃO-072** (ver seção 4)           |

**Conclusão:** a entrega da Spec 072 está pronta, testada, corrigida e documentada. A
única coisa que impede um _gate completo_ 100% verde são lacunas **que não pertencem à
Spec 072** (controllers do financeiro/Spec 071 e um erro de tipo pré-existente no
calendar), além de itens de **ambiente** (binário nativo do bcrypt, e2e Playwright).

---

## 2. Evidência — o que rodou e deu verde

Comandos executados neste worktree em 2026-12-29:

```
# backend/
npx jest src/ai-memory src/platform-jobs
→ Test Suites: 7 passed, 7 total · Tests: 1 skipped, 62 passed, 63 total

npx jest src/auth/support-access-denied.spec.ts   # após a correção
→ Tests: 1 failed (só a igualdade de registro — 5 controllers do 071), 243 passed

npx tsc --noEmit
→ só 1 erro PRÉ-EXISTENTE em src/calendar/field-photo-upload.spec.ts:454 (não é da 072)

npx eslint src/ai-memory src/platform-jobs --max-warnings 0
→ exit 0 (limpo)

# pre-commit (lefthook) no commit 3097229
→ format-check ✔️ · lint ✔️ · gate-foundation ✔️ GATE_PASS (77 s)
```

As suites verdes cobrem: dedupe/reforço idempotente, LGPD (forget/export, exclusão de
`FORGOTTEN`), sanitização de segredos, busca FTS + reclassificação semântica com
_fallback_, provedor de embeddings (parsing + degradação), ingestão de resumo por
conversa (guard de obsolescência), `forget` no expurgo LGPD, os 3 crons (lock/skip/no-op)
e o backfill (no-op desligado, gravação+`remaining`, `failed`, multi-tenant). O teste de
isolamento RLS fica _gated_ (`RUN_RLS_INTEGRATION=1`) para o Postgres real do MUSE/CI.

---

## 3. Correção feita nesta validação (parte da entrega)

O _gate_ completo revelou que o **AiMemoryController** (novo na Spec 072) não estava
registrado no teste de cobertura de acesso **spec-048/050**
(`auth/support-access-denied.spec.ts`), que exige que **todo** controller declare o
acesso de SUPPORT (allowlist de campo) ou seja **negado**.

**Corrigido** (commit `3097229`, born-closed):

- Leitura de `ai-memory` (`GET /`, `/context`, `/:id`) passou de ADMIN/MANAGER/SUPPORT
  para **ADMIN/MANAGER**. SUPPORT (técnico de campo) é **negado** — a memória agrega PII
  de vários titulares, fora do escopo do app do técnico; nenhum consumidor SUPPORT-facing
  usa a rota (verificado em frontend/workers/ai-services/n8n).
- `AiMemoryController` **registrado** em `CONTROLLERS`; todas as asserções por handler
  passam (SUPPORT negado).
- Documentação (`documentacao-memoria-permanente.md` v1.5) atualizada.

---

## 4. Bloqueios do gate completo que **não são da Spec 072** (dono claro)

Para um `npm run gate` 100% verde, estes itens — **anteriores e independentes da Spec
072** — precisam ser fechados pelos respectivos donos/ambiente:

| #   | Item                                                                                  | Natureza / dono                             | Situação                                                                     |
| --- | ------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------- |
| 1   | `auth/support-access-denied.spec.ts` vermelho: 5 `Finance*Controller` não registrados | **Código — Spec 071 (financeiro)**          | Registrar os 5 controllers na lista e confirmar SUPPORT negado. Fora da 072. |
| 2   | `calendar/field-photo-upload.spec.ts:454` — `error TS2345` (string \| null)           | **Código — pré-existente (calendar)**       | Ajustar o tipo/guarda de `link.token` no teste. Fora da 072.                 |
| 3   | `bcrypt` — `Cannot find module bcrypt_lib.node` (auth/identity falhavam)              | **Ambiente** (binário nativo não compilado) | **Resolvido aqui** com `npm rebuild bcrypt`; refazer no ambiente do MUSE/CI. |
| 4   | `e2e` (Playwright) falha ao subir webserver — múltiplos lockfiles                     | **Ambiente** (worktree + pnpm-lock extra)   | Non-blocking no gate; resolver lockfiles no deploy. Não toca a 072.          |
| 5   | `security-audit` — high findings                                                      | **Supply chain** (já waived)                | Waiver em `docs/security/npm-audit-waivers.md`. Non-blocking.                |

> Honestidade (EDD): nenhum dos itens acima é causado pela Spec 072 — provado por
> `git diff --name-only 711f754..HEAD`, que mostra que os 5 commits da 072 tocam apenas
> `ai-memory/`, `platform-jobs/`, `ai-agents/`, `lgpd/`, `prisma/`, `app.module.ts` e os
> docs/specs do 072 — **nada** em `auth/`, `identity/`, `calendar/` ou no financeiro.
> O item #1 passou a aparecer só porque a 072 **acrescentou** o AiMemoryController à mesma
> asserção já vermelha; isso foi **corrigido** (seção 3), restando apenas os 5 do 071.

---

## 5. O que só o ambiente do MUSE/CI valida (não afirmável aqui)

- Aplicação da migration `20261229120000_memoria_permanente` em Postgres real.
- Isolamento RLS cross-tenant (`RUN_RLS_INTEGRATION=1`).
- Qualidade semântica real dos embeddings (depende do modelo em `ai-services`).
- Backfill ponta a ponta até `remaining = 0` (com embeddings ligado).
- Crons + RabbitMQ + Redis reais ponta a ponta.

Passos operacionais no [`guia-integracao-muse.md`](guia-integracao-muse.md), seções 4–8.

_Fim do relatório — Inova CRM AI · Spec 072 · validação de entrega._
