-- Spec 061 fatia 2a: lease do flush do outbox, dedup de webhook de
-- entrada e ledger de entrega do webhook de saída.
-- Tabelas novas nascem com RLS ENABLE+FORCE, política tenant_isolation e
-- grants mínimos ao papel restrito da API (crm_app), na mesma migration
-- (regra permanente). Aditiva e idempotente (repetir = mesmo estado).
-- Migration roda como dono; API roda como crm_app (NOBYPASSRLS).

-- 1) Outbox: claim com lease + fencing (claim deixa de ser publicação).
ALTER TABLE "outbox_events" ADD COLUMN IF NOT EXISTS "claim_token" TEXT;
ALTER TABLE "outbox_events" ADD COLUMN IF NOT EXISTS "claim_expires_at" TIMESTAMP(3);
ALTER TABLE "outbox_events" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "outbox_events_claim_expires_at_idx"
  ON "outbox_events"("claim_expires_at");

-- 2) Dedup de webhook de entrada: unique(tenant, provedor, event_id).
CREATE TABLE IF NOT EXISTS "webhook_inbound_events" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "event_id" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'processing',
  "owner_token" TEXT NOT NULL,
  "attempt_count" INTEGER NOT NULL DEFAULT 1,
  "lease_expires_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "webhook_inbound_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webhook_inbound_events_state_check"
    CHECK ("state" IN ('processing', 'completed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_inbound_events_scope_key"
  ON "webhook_inbound_events"("tenant_id", "provider", "event_id");
CREATE INDEX IF NOT EXISTS "webhook_inbound_events_tenant_id_idx"
  ON "webhook_inbound_events"("tenant_id");

-- 3) Ledger de entrega do webhook de saída.
CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "subscription_id" TEXT NOT NULL,
  "event_id" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "claim_token" TEXT,
  "claim_expires_at" TIMESTAMP(3),
  "last_status" INTEGER,
  "last_error" TEXT,
  "sent_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webhook_deliveries_state_check"
    CHECK ("state" IN ('pending', 'sent', 'unknown', 'failed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_deliveries_scope_key"
  ON "webhook_deliveries"("tenant_id", "subscription_id", "event_id");
CREATE INDEX IF NOT EXISTS "webhook_deliveries_tenant_id_idx"
  ON "webhook_deliveries"("tenant_id");
CREATE INDEX IF NOT EXISTS "webhook_deliveries_state_idx"
  ON "webhook_deliveries"("state");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'webhook_inbound_events_tenant_id_fkey') THEN
    ALTER TABLE "webhook_inbound_events" ADD CONSTRAINT "webhook_inbound_events_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'webhook_deliveries_tenant_id_fkey') THEN
    ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'webhook_deliveries_subscription_id_fkey') THEN
    ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_subscription_id_fkey"
      FOREIGN KEY ("subscription_id") REFERENCES "webhook_subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS desde o nascimento, mesmo padrão de idempotency_records.
-- Sem contexto app.tenant_id, nada é lido nem escrito (fail-closed).
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['webhook_inbound_events', 'webhook_deliveries']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I AS PERMISSIVE FOR ALL '
      'USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')) '
      'WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO crm_app', t);
    END IF;
  END LOOP;
END $$;
