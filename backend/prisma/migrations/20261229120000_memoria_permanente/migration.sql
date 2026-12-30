-- Spec 075 fatia 1 — Memória permanente do CRM (retenção b3 de 12 meses aplicada no backend).
--
-- Migration ADITIVA e IDEMPOTENTE: não altera conversations/conversation_messages/
-- ai_suggestions nem qualquer tabela existente. 2 tabelas novas, ambas nascendo
-- com RLS ativa+forçada, política tenant_isolation e grants mínimos ao papel
-- restrito da API (crm_app), na MESMA migration. Busca textual via GIN
-- to_tsvector('portuguese', ...) reusando o padrão da spec 031 (sem pgvector;
-- o índice vetorial entra na Fatia 3 no ambiente do Carlos).

-- ─── Tipos enum ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'MemoryScope') THEN
    CREATE TYPE "MemoryScope" AS ENUM ('TENANT', 'USER', 'CONTACT', 'COMPANY', 'LEAD', 'CONVERSATION');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'MemoryKind') THEN
    CREATE TYPE "MemoryKind" AS ENUM ('FACT', 'PREFERENCE', 'SUMMARY', 'EVENT', 'ENTITY', 'INSIGHT');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'MemoryStatus') THEN
    CREATE TYPE "MemoryStatus" AS ENUM ('ACTIVE', 'ARCHIVED', 'FORGOTTEN');
  END IF;
END $$;

-- ─── Tabelas ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "ai_memory_items" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "scope" "MemoryScope" NOT NULL,
  "subject_id" TEXT,
  "kind" "MemoryKind" NOT NULL,
  "title" TEXT,
  "content" TEXT NOT NULL,
  "importance" INTEGER NOT NULL DEFAULT 0,
  "occurrences" INTEGER NOT NULL DEFAULT 1,
  "last_reinforced_at" TIMESTAMP(3),
  "pii" BOOLEAN NOT NULL DEFAULT true,
  "status" "MemoryStatus" NOT NULL DEFAULT 'ACTIVE',
  "source_type" TEXT,
  "source_id" TEXT,
  "dedupe_key" TEXT,
  "expires_at" TIMESTAMP(3),
  "embedding" JSONB,
  "embedding_model" TEXT,
  "created_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_memory_items_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ai_memory_access_log" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "actor_id" TEXT,
  "action" TEXT NOT NULL,
  "scope" "MemoryScope",
  "subject_id" TEXT,
  "query" TEXT,
  "result_count" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_memory_access_log_pkey" PRIMARY KEY ("id")
);

-- ─── Índices e uniques ───────────────────────────────────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS "ai_memory_items_tenant_id_dedupe_key_key" ON "ai_memory_items"("tenant_id", "dedupe_key");
CREATE INDEX IF NOT EXISTS "ai_memory_items_tenant_id_idx" ON "ai_memory_items"("tenant_id");
CREATE INDEX IF NOT EXISTS "ai_memory_items_tenant_id_scope_subject_id_idx" ON "ai_memory_items"("tenant_id", "scope", "subject_id");
CREATE INDEX IF NOT EXISTS "ai_memory_items_tenant_id_kind_idx" ON "ai_memory_items"("tenant_id", "kind");
CREATE INDEX IF NOT EXISTS "ai_memory_items_tenant_id_status_idx" ON "ai_memory_items"("tenant_id", "status");
CREATE INDEX IF NOT EXISTS "ai_memory_items_tenant_id_expires_at_idx" ON "ai_memory_items"("tenant_id", "expires_at");

-- Busca textual em português (reuso do padrão da spec 031).
CREATE INDEX IF NOT EXISTS "ai_memory_items_fts_idx" ON "ai_memory_items"
  USING GIN (to_tsvector('portuguese', coalesce("title", '') || ' ' || "content"));

CREATE INDEX IF NOT EXISTS "ai_memory_access_log_tenant_id_idx" ON "ai_memory_access_log"("tenant_id");
CREATE INDEX IF NOT EXISTS "ai_memory_access_log_tenant_id_action_created_at_idx" ON "ai_memory_access_log"("tenant_id", "action", "created_at");
CREATE INDEX IF NOT EXISTS "ai_memory_access_log_tenant_id_subject_id_idx" ON "ai_memory_access_log"("tenant_id", "subject_id");

-- ─── Foreign keys ────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_memory_items_tenant_id_fkey') THEN
    ALTER TABLE "ai_memory_items" ADD CONSTRAINT "ai_memory_items_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_memory_access_log_tenant_id_fkey') THEN
    ALTER TABLE "ai_memory_access_log" ADD CONSTRAINT "ai_memory_access_log_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- ─── RLS desde o nascimento (mesmo padrão das specs 041/051) ────
DO $$
DECLARE
  t text;
  tables text[] := ARRAY['ai_memory_items', 'ai_memory_access_log'];
BEGIN
  FOREACH t IN ARRAY tables
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         AS PERMISSIVE
         FOR ALL
         USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))
         WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      t
    );
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO crm_app', t);
    END IF;
  END LOOP;
END $$;
