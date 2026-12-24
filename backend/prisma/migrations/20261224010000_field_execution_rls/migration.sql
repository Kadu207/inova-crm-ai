-- Spec 038 etapa 1: backend de execução em campo (app do técnico).
-- Migration aditiva: nenhuma tabela/coluna existente é alterada ou removida;
-- a agenda atual segue funcionando sem backfill. Cada tabela nova nasce com
-- RLS ativa/forçada, política tenant_isolation e grants mínimos ao papel
-- restrito da API (crm_app), na mesma migration (regra permanente).
-- Migration roda como dono do banco; a API roda como crm_app (NOBYPASSRLS).

-- Novo desfecho de campo: não realizado (motivo obrigatório no backend).
ALTER TYPE "CalendarEventStatus" ADD VALUE IF NOT EXISTS 'NOT_DONE';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FieldPhotoKind') THEN
    CREATE TYPE "FieldPhotoKind" AS ENUM ('BEFORE', 'DURING', 'AFTER');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "field_executions" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "calendar_event_id" TEXT NOT NULL,
  "technician_id" TEXT,
  "en_route_at" TIMESTAMP(3),
  "arrived_at" TIMESTAMP(3),
  "started_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "not_done_at" TIMESTAMP(3),
  "not_done_reason" TEXT,
  "notes" TEXT,
  "materials" TEXT,
  "signature_name" TEXT,
  "signature_storage_key" TEXT,
  "signature_waived_reason" TEXT,
  "created_by_id" TEXT,
  "updated_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "field_executions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "field_checklist_items" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "execution_id" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "required" BOOLEAN NOT NULL DEFAULT false,
  "done" BOOLEAN NOT NULL DEFAULT false,
  "done_at" TIMESTAMP(3),
  "done_by_id" TEXT,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "field_checklist_items_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "field_photos" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "execution_id" TEXT NOT NULL,
  "kind" "FieldPhotoKind" NOT NULL,
  "storage_key" TEXT NOT NULL,
  "caption" TEXT,
  "taken_at" TIMESTAMP(3),
  "uploaded_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "field_photos_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "field_sync_operations" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "calendar_event_id" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "payload_hash" TEXT NOT NULL,
  "result" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "field_sync_operations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "field_client_links" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "calendar_event_id" TEXT NOT NULL,
  "token_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "revoked_at" TIMESTAMP(3),
  "created_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "field_client_links_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "field_executions_calendar_event_id_key"
  ON "field_executions"("calendar_event_id");
CREATE INDEX IF NOT EXISTS "field_executions_tenant_id_idx"
  ON "field_executions"("tenant_id");
CREATE INDEX IF NOT EXISTS "field_executions_tenant_id_technician_id_idx"
  ON "field_executions"("tenant_id", "technician_id");
CREATE UNIQUE INDEX IF NOT EXISTS "field_checklist_items_execution_id_label_key"
  ON "field_checklist_items"("execution_id", "label");
CREATE INDEX IF NOT EXISTS "field_checklist_items_tenant_id_idx"
  ON "field_checklist_items"("tenant_id");
CREATE INDEX IF NOT EXISTS "field_checklist_items_tenant_id_execution_id_idx"
  ON "field_checklist_items"("tenant_id", "execution_id");
CREATE UNIQUE INDEX IF NOT EXISTS "field_photos_tenant_id_storage_key_key"
  ON "field_photos"("tenant_id", "storage_key");
CREATE INDEX IF NOT EXISTS "field_photos_tenant_id_idx"
  ON "field_photos"("tenant_id");
CREATE INDEX IF NOT EXISTS "field_photos_tenant_id_execution_id_idx"
  ON "field_photos"("tenant_id", "execution_id");
CREATE UNIQUE INDEX IF NOT EXISTS "field_sync_operations_tenant_id_idempotency_key_key"
  ON "field_sync_operations"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "field_sync_operations_tenant_id_idx"
  ON "field_sync_operations"("tenant_id");
CREATE UNIQUE INDEX IF NOT EXISTS "field_client_links_token_hash_key"
  ON "field_client_links"("token_hash");
CREATE INDEX IF NOT EXISTS "field_client_links_tenant_id_idx"
  ON "field_client_links"("tenant_id");
CREATE INDEX IF NOT EXISTS "field_client_links_tenant_id_calendar_event_id_idx"
  ON "field_client_links"("tenant_id", "calendar_event_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_executions_tenant_id_fkey') THEN
    ALTER TABLE "field_executions" ADD CONSTRAINT "field_executions_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_executions_calendar_event_id_fkey') THEN
    ALTER TABLE "field_executions" ADD CONSTRAINT "field_executions_calendar_event_id_fkey"
      FOREIGN KEY ("calendar_event_id") REFERENCES "calendar_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_checklist_items_tenant_id_fkey') THEN
    ALTER TABLE "field_checklist_items" ADD CONSTRAINT "field_checklist_items_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_checklist_items_execution_id_fkey') THEN
    ALTER TABLE "field_checklist_items" ADD CONSTRAINT "field_checklist_items_execution_id_fkey"
      FOREIGN KEY ("execution_id") REFERENCES "field_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_photos_tenant_id_fkey') THEN
    ALTER TABLE "field_photos" ADD CONSTRAINT "field_photos_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_photos_execution_id_fkey') THEN
    ALTER TABLE "field_photos" ADD CONSTRAINT "field_photos_execution_id_fkey"
      FOREIGN KEY ("execution_id") REFERENCES "field_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_sync_operations_tenant_id_fkey') THEN
    ALTER TABLE "field_sync_operations" ADD CONSTRAINT "field_sync_operations_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_client_links_tenant_id_fkey') THEN
    ALTER TABLE "field_client_links" ADD CONSTRAINT "field_client_links_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_client_links_calendar_event_id_fkey') THEN
    ALTER TABLE "field_client_links" ADD CONSTRAINT "field_client_links_calendar_event_id_fkey"
      FOREIGN KEY ("calendar_event_id") REFERENCES "calendar_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS desde o nascimento: isolamento por tenant em todas as tabelas novas,
-- mesmo padrão de 20260720050000_tenant_rls / 20260818013000_rls_webhook_bulk_custom.
DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'field_executions',
    'field_checklist_items',
    'field_photos',
    'field_sync_operations',
    'field_client_links'
  ];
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
    -- Grants mínimos ao papel restrito da API (se já existir neste banco).
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO crm_app', t);
    END IF;
  END LOOP;
END $$;
