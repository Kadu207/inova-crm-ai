-- Spec 061 fatia 2b: ledger de envio de notificação (Telegram).
-- Tabela nova nasce com RLS ENABLE+FORCE, política tenant_isolation e
-- grants mínimos ao papel restrito da API (crm_app), na mesma migration
-- (regra permanente). Aditiva e idempotente (repetir = mesmo estado).
-- Migration roda como dono; API roda como crm_app (NOBYPASSRLS).

CREATE TABLE IF NOT EXISTS "notification_deliveries" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "channel" TEXT NOT NULL DEFAULT 'telegram',
  "kind" TEXT NOT NULL,
  "dedup_key" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "claim_token" TEXT,
  "lease_expires_at" TIMESTAMP(3),
  "last_error" TEXT,
  "sent_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notification_deliveries_state_check"
    CHECK ("state" IN ('pending', 'sent', 'unknown', 'failed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "notification_deliveries_scope_key"
  ON "notification_deliveries"("tenant_id", "channel", "dedup_key");
CREATE INDEX IF NOT EXISTS "notification_deliveries_tenant_id_idx"
  ON "notification_deliveries"("tenant_id");
CREATE INDEX IF NOT EXISTS "notification_deliveries_tenant_id_state_created_at_idx"
  ON "notification_deliveries"("tenant_id", "state", "created_at");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_deliveries_tenant_id_fkey') THEN
    ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS desde o nascimento, mesmo padrão de idempotency_records.
-- Sem contexto app.tenant_id, nada é lido nem escrito (fail-closed).
DO $$
BEGIN
  EXECUTE 'ALTER TABLE "notification_deliveries" ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE "notification_deliveries" FORCE ROW LEVEL SECURITY';
  EXECUTE 'DROP POLICY IF EXISTS tenant_isolation ON "notification_deliveries"';
  EXECUTE
    'CREATE POLICY tenant_isolation ON "notification_deliveries" AS PERMISSIVE FOR ALL '
    'USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')) '
    'WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))';
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "notification_deliveries" TO crm_app';
  END IF;
END $$;
