-- Spec 061 fatia 1: núcleo de idempotência por tentativa.
-- Tabela nova nasce com RLS ativa/forçada, política tenant_isolation e
-- grants mínimos ao papel restrito da API (crm_app), na mesma migration
-- (regra permanente). Migration roda como dono; API roda como crm_app
-- (NOSUPERUSER/NOBYPASSRLS). Aditiva e idempotente (repetir = mesmo estado).

CREATE TABLE IF NOT EXISTS "idempotency_records" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "actor_type" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "operation_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "request_fingerprint" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'in_progress',
  "owner_token" TEXT NOT NULL,
  "attempt_count" INTEGER NOT NULL DEFAULT 1,
  "response_status" INTEGER,
  "resource_type" TEXT,
  "resource_id" TEXT,
  "response_snapshot" JSONB,
  "lease_expires_at" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3) NOT NULL,
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "idempotency_records_actor_type_check"
    CHECK ("actor_type" IN ('user', 'public', 'platform', 'token')),
  CONSTRAINT "idempotency_records_state_check"
    CHECK ("state" IN ('in_progress', 'completed', 'failed'))
);

-- Escopo da chave: tenant + ator + operação + chave. Chave igual em outro
-- tenant/ator/operação é independente, sem oráculo de existência.
CREATE UNIQUE INDEX IF NOT EXISTS "idempotency_records_scope_key"
  ON "idempotency_records"("tenant_id", "actor_type", "actor_id", "operation_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "idempotency_records_tenant_id_idx"
  ON "idempotency_records"("tenant_id");
CREATE INDEX IF NOT EXISTS "idempotency_records_expires_at_idx"
  ON "idempotency_records"("expires_at");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'idempotency_records_tenant_id_fkey') THEN
    ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS desde o nascimento: isolamento por tenant, mesmo padrão de
-- 20261224180000_field_reminders_rls. Sem contexto app.tenant_id, nada
-- é lido nem escrito (fail-closed).
DO $$
BEGIN
  EXECUTE 'ALTER TABLE "idempotency_records" ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE "idempotency_records" FORCE ROW LEVEL SECURITY';
  EXECUTE 'DROP POLICY IF EXISTS tenant_isolation ON "idempotency_records"';
  EXECUTE 'CREATE POLICY tenant_isolation ON "idempotency_records"
    AS PERMISSIVE
    FOR ALL
    USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))
    WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))';
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "idempotency_records" TO crm_app';
  END IF;
END $$;
