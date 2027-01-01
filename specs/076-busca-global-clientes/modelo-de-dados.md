# Spec 076 — Modelo de dados (Fatia 0: cadastro de cliente PF/PJ)

Complementa [`spec.md`](./spec.md) §4. Detalha o diff de schema, a migration e o teste de RLS.

## 1. Existente (reaproveitar, não recriar)

- Enum Prisma/DB `ClientType { PF, PJ }` — criado pela Spec 072
  (`20261229010000_proposta_dados_cliente_pagamento/migration.sql`). **Reusar.**
- `contacts` com `tenant_isolation` (ENABLE+FORCE, `app.tenant_id`) desde
  `20260720050000_tenant_rls`. `@@unique([tenantId, id])` (FK composta, padrão anti-cross-tenant).
- Helpers validados em `backend/src/common/client-data.ts`: `isValidCpf`, `isValidCnpj`,
  `formatDocument`, `maskDocument`, `isValidPhone`, `isValidWhatsapp`, `phoneDigits`,
  `formatPhone`, `isValidEmail`. **Reusar — não duplicar.**

## 2. Diff do `model Contact` (Prisma)

```prisma
model Contact {
  id                 String    @id @default(cuid())
  tenantId           String    @map("tenant_id")
  companyId          String?   @map("company_id")
  name               String
  // ── Fatia 0 (Spec 076): cadastro de cliente PF/PJ ──────────────
  personType         ClientType? @map("person_type")   // PF | PJ
  document           String?                            // CPF (PF) ou CNPJ (PJ), formatado
  instagram          String?                            // handle sem @, minúsculas
  phoneSecondary     String?    @map("phone_secondary") // telefone secundário, formatado
  whatsapp           String?                            // telefone WhatsApp real (DDD+9)
  // ───────────────────────────────────────────────────────────────
  email              String?
  phone              String?
  whatsappExternalId String?   @map("whatsapp_external_id") // jid/wa_id técnico — inalterado
  telegramExternalId String?   @map("telegram_external_id")
  telegramUsername   String?   @map("telegram_username")
  title              String?
  customFields       Json?     @map("custom_fields")
  // ... (auditoria, relações, índices existentes inalterados) ...

  @@unique([tenantId, id])
  @@index([tenantId])
  @@index([tenantId, email])
  @@index([tenantId, whatsappExternalId])
  @@index([tenantId, telegramExternalId])
  @@index([tenantId, deletedAt])
  // Índices de busca (coluna normalizada + pg_trgm/btree) entram na FATIA 1,
  // na mesma migration-mãe de `contacts`, com teste cross-tenant próprio.
  @@map("contacts")
}
```

Nenhuma relação nova. Nenhuma coluna `NOT NULL`. Nenhum índice novo nesta fatia (índices de
performance da busca são da Fatia 1, para não criar índice sobre coluna que ainda não é
consultada).

## 3. Migration `NNNNNNNNNNNNNN_cadastro_cliente_pf_pj` (sketch, aditiva)

```sql
-- Spec 076 Fatia 0 — cadastro de cliente PF/PJ em contacts.
-- Aditiva e anulável: linhas existentes intactas. contacts já tem RLS
-- tenant_isolation (FORCE) + grants de tabela p/ crm_app; colunas novas
-- herdam política e grant. Reusa o enum "ClientType" (Spec 072). Sem tabela nova.

ALTER TABLE "contacts"
  ADD COLUMN IF NOT EXISTS "person_type" "ClientType",
  ADD COLUMN IF NOT EXISTS "document" TEXT,
  ADD COLUMN IF NOT EXISTS "instagram" TEXT,
  ADD COLUMN IF NOT EXISTS "phone_secondary" TEXT,
  ADD COLUMN IF NOT EXISTS "whatsapp" TEXT;

-- Grant defensivo (no-op se já coberto por grant de tabela). crm_app é
-- NOSUPERUSER/NOBYPASSRLS; DDL roda como dono (inova) — em prod, aplicar
-- como superuser + `prisma migrate resolve --applied`, como nas specs 031/033/072.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "contacts" TO "crm_app";
  END IF;
END $$;

-- Sem backfill automático nesta fatia (decisão: campos nascem nulos). Ver spec.md §4.5.
```

Idempotente (`IF NOT EXISTS`), segue a convenção "migrations manuais idempotentes +
`prisma migrate resolve --applied`" (project-memory). O arquivo final será conferido contra
o diff que o Prisma gera a partir do schema (igual ao que a 072 fez).

## 4. Teste de RLS cross-tenant (EDD)

Arquivo novo `backend/src/contacts/contact-cadastro-rls.spec.ts`, gated por
`RUN_RLS_INTEGRATION=1` (sem Postgres real, fica `skip` — como o padrão da 071/075):

1. Semear tenant A e tenant B; criar contato em A com `document`/`whatsapp`/`instagram`.
2. Sob `app.tenant_id = B` (papel `crm_app`), `SELECT ... FROM contacts WHERE document = <A>`
   retorna **0 linhas** (isolamento de leitura nas colunas novas).
3. Sob `app.tenant_id = B`, `UPDATE contacts SET document=... WHERE id = <A.id>` afeta **0 linhas**
   (isolamento de escrita / `WITH CHECK`).
4. Sob `app.tenant_id = A`, os mesmos campos são legíveis/graváveis (controle positivo).

Isso prova que as colunas novas **herdam** `tenant_isolation` sem nada além da migration
aditiva. A prova só vale com Postgres real + papel `crm_app` (ambiente do Carlos/CI), o que
a spec declara honestamente (EDD).

## 5. Validação unitária (TDD, sem banco)

- Reuso de `isValidCpf/isValidCnpj/isValidWhatsapp/isValidPhone/formatDocument/maskDocument`
  já coberto por `client-data.spec.ts`; Fatia 0 adiciona:
  - `normalizeContactIdentity()` (função pura nova em `contacts/` ou `common/`): recebe
    `{personType, document, instagram, phoneSecondary, whatsapp}`, valida por tipo, formata,
    normaliza instagram; erro → `BadRequestException`. Testes: PF/PJ válido/ inválido,
    instagram com/sem `@`, whatsapp sem 9, telefone fixo em `whatsapp` → 400, nulos preservam.
  - Máscara na ficha por papel: teste do service/controller — **SALES, SUPPORT e VIEWER
    mascaram**; SUPER_ADMIN/ADMIN/MANAGER veem completo (decisão de Carlos, mais restritiva
    que a 072; usa predicado novo `canSeeFullClientDocument`, sem tocar `isCommercial`/072).
