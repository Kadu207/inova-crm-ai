-- Spec 035/036/037: group flag, native agenda, calendar OAuth accounts

ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "is_group" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "title" TEXT;
CREATE INDEX IF NOT EXISTS "conversations_tenant_id_is_group_idx"
  ON "conversations"("tenant_id", "is_group");

CREATE TABLE IF NOT EXISTS "calendar_events" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "starts_at" TIMESTAMP(3) NOT NULL,
  "ends_at" TIMESTAMP(3) NOT NULL,
  "all_day" BOOLEAN NOT NULL DEFAULT false,
  "type" TEXT NOT NULL DEFAULT 'meeting',
  "notes" TEXT,
  "assigned_to_id" TEXT,
  "conversation_id" TEXT,
  "lead_id" TEXT,
  "task_id" TEXT,
  "provider" TEXT NOT NULL DEFAULT 'crm',
  "external_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "calendar_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "calendar_events_tenant_id_provider_external_id_key"
  ON "calendar_events"("tenant_id", "provider", "external_id");
CREATE INDEX IF NOT EXISTS "calendar_events_tenant_id_idx" ON "calendar_events"("tenant_id");
CREATE INDEX IF NOT EXISTS "calendar_events_tenant_id_starts_at_idx"
  ON "calendar_events"("tenant_id", "starts_at");

CREATE TABLE IF NOT EXISTS "calendar_accounts" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "access_token" TEXT NOT NULL,
  "refresh_token" TEXT,
  "expires_at" TIMESTAMP(3),
  "email" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "calendar_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "calendar_accounts_tenant_id_user_id_provider_key"
  ON "calendar_accounts"("tenant_id", "user_id", "provider");
CREATE INDEX IF NOT EXISTS "calendar_accounts_tenant_id_idx" ON "calendar_accounts"("tenant_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_tenant_id_fkey') THEN
    ALTER TABLE "calendar_events"
      ADD CONSTRAINT "calendar_events_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_conversation_id_fkey') THEN
    ALTER TABLE "calendar_events"
      ADD CONSTRAINT "calendar_events_conversation_id_fkey"
      FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_accounts_tenant_id_fkey') THEN
    ALTER TABLE "calendar_accounts"
      ADD CONSTRAINT "calendar_accounts_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "calendar_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "calendar_events" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "calendar_events";
CREATE POLICY tenant_isolation ON "calendar_events"
  AS PERMISSIVE FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE "calendar_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "calendar_accounts" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "calendar_accounts";
CREATE POLICY tenant_isolation ON "calendar_accounts"
  AS PERMISSIVE FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "calendar_events" TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "calendar_accounts" TO crm_app;
