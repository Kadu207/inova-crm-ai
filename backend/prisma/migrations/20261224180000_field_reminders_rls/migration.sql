-- Spec 044: lembretes Telegram do técnico (configuração por técnico +
-- entregas idempotentes/auditadas).
-- Migration aditiva: nenhuma tabela/coluna existente é alterada ou removida.
-- Cada tabela nova nasce com RLS ativa/forçada, política tenant_isolation e
-- grants mínimos ao papel restrito da API (crm_app), na mesma migration
-- (regra permanente). Migration roda como dono; API roda como crm_app
-- (NOSUPERUSER/NOBYPASSRLS).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FieldReminderDeliveryStatus') THEN
    CREATE TYPE "FieldReminderDeliveryStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SKIPPED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "field_reminder_configs" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "lead_minutes" INTEGER NOT NULL DEFAULT 60,
  "telegram_chat_id" TEXT,
  "updated_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "field_reminder_configs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "field_reminder_configs_lead_minutes_range" CHECK (
    "lead_minutes" >= 5 AND "lead_minutes" <= 1440
  )
);

CREATE TABLE IF NOT EXISTS "field_reminder_deliveries" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "calendar_event_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "lead_minutes" INTEGER NOT NULL,
  "event_starts_at" TIMESTAMP(3) NOT NULL,
  "scheduled_for" TIMESTAMP(3) NOT NULL,
  "status" "FieldReminderDeliveryStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "sent_at" TIMESTAMP(3),
  "last_error" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "field_reminder_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "field_reminder_configs_tenant_id_user_id_key"
  ON "field_reminder_configs"("tenant_id", "user_id");
CREATE INDEX IF NOT EXISTS "field_reminder_configs_tenant_id_idx"
  ON "field_reminder_configs"("tenant_id");
-- Idempotência do lembrete: um por atendimento/técnico/antecedência/horário
-- snapshot. Reagendar muda event_starts_at e gera lembrete novo; repetir o
-- cron não duplica envio.
CREATE UNIQUE INDEX IF NOT EXISTS "field_reminder_deliveries_dedup_key"
  ON "field_reminder_deliveries"("tenant_id", "calendar_event_id", "user_id", "lead_minutes", "event_starts_at");
CREATE INDEX IF NOT EXISTS "field_reminder_deliveries_tenant_id_idx"
  ON "field_reminder_deliveries"("tenant_id");
CREATE INDEX IF NOT EXISTS "field_reminder_deliveries_tenant_id_user_id_scheduled_for_idx"
  ON "field_reminder_deliveries"("tenant_id", "user_id", "scheduled_for");
CREATE INDEX IF NOT EXISTS "field_reminder_deliveries_tenant_id_status_scheduled_for_idx"
  ON "field_reminder_deliveries"("tenant_id", "status", "scheduled_for");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_reminder_configs_tenant_id_fkey') THEN
    ALTER TABLE "field_reminder_configs" ADD CONSTRAINT "field_reminder_configs_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_reminder_configs_user_id_fkey') THEN
    ALTER TABLE "field_reminder_configs" ADD CONSTRAINT "field_reminder_configs_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_reminder_deliveries_tenant_id_fkey') THEN
    ALTER TABLE "field_reminder_deliveries" ADD CONSTRAINT "field_reminder_deliveries_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_reminder_deliveries_calendar_event_id_fkey') THEN
    ALTER TABLE "field_reminder_deliveries" ADD CONSTRAINT "field_reminder_deliveries_calendar_event_id_fkey"
      FOREIGN KEY ("calendar_event_id") REFERENCES "calendar_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'field_reminder_deliveries_user_id_fkey') THEN
    ALTER TABLE "field_reminder_deliveries" ADD CONSTRAINT "field_reminder_deliveries_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS desde o nascimento: isolamento por tenant nas tabelas novas,
-- mesmo padrão de 20261224120000_sla_protocolo.
DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'field_reminder_configs',
    'field_reminder_deliveries'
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
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO crm_app', t);
    END IF;
  END LOOP;
END $$;
