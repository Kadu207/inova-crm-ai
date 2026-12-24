-- Spec 040: SLA de atendimento com protocolo.
-- Migration aditiva: nenhuma tabela/coluna existente é alterada ou removida.
-- Cada tabela nova nasce com RLS ativa/forçada, política tenant_isolation e
-- grants mínimos ao papel restrito da API (crm_app), na mesma migration
-- (regra permanente). Migration roda como dono; API roda como crm_app
-- (NOSUPERUSER/NOBYPASSRLS).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SlaCustomerKind') THEN
    CREATE TYPE "SlaCustomerKind" AS ENUM ('AVULSO', 'CONTRATO');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SlaPriority') THEN
    CREATE TYPE "SlaPriority" AS ENUM ('CRITICAL', 'HIGH', 'NORMAL', 'LOW');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SlaChannel') THEN
    CREATE TYPE "SlaChannel" AS ENUM ('SITE', 'WHATSAPP', 'TELEGRAM', 'INSTAGRAM', 'MANUAL');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SlaTicketStatus') THEN
    CREATE TYPE "SlaTicketStatus" AS ENUM ('OPEN', 'PAUSED', 'RESOLVED', 'CANCELLED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SlaPauseReason') THEN
    CREATE TYPE "SlaPauseReason" AS ENUM ('WAITING_CLIENT', 'WAITING_PART', 'WAITING_APPROVAL');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SlaMilestone') THEN
    CREATE TYPE "SlaMilestone" AS ENUM ('FIRST_RESPONSE', 'DIAGNOSIS', 'RESOLUTION');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SlaEventType') THEN
    CREATE TYPE "SlaEventType" AS ENUM (
      'CREATED', 'PRIORITY_CHANGED', 'ASSIGNED', 'FIRST_RESPONSE', 'DIAGNOSIS',
      'RESOLVED', 'PAUSED', 'RESUMED', 'CANCELLED', 'ALERT_50', 'ALERT_80', 'BREACHED'
    );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "sla_policies" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "customer_kind" "SlaCustomerKind" NOT NULL,
  "priority" "SlaPriority" NOT NULL,
  "first_response_minutes" INTEGER NOT NULL,
  "diagnosis_minutes" INTEGER,
  "resolution_minutes" INTEGER NOT NULL,
  "after_hours" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sla_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sla_policies_minutes_positive" CHECK (
    "first_response_minutes" > 0
    AND "resolution_minutes" > 0
    AND ("diagnosis_minutes" IS NULL OR "diagnosis_minutes" > 0)
  )
);

CREATE TABLE IF NOT EXISTS "sla_tickets" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "protocol" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "channel" "SlaChannel" NOT NULL DEFAULT 'MANUAL',
  "customer_kind" "SlaCustomerKind" NOT NULL,
  "priority" "SlaPriority" NOT NULL DEFAULT 'NORMAL',
  "status" "SlaTicketStatus" NOT NULL DEFAULT 'OPEN',
  "company_id" TEXT,
  "contact_id" TEXT,
  "conversation_id" TEXT,
  "calendar_event_id" TEXT,
  "contract_id" TEXT,
  "assigned_to_id" TEXT,
  "created_by_id" TEXT,
  "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "first_response_at" TIMESTAMP(3),
  "diagnosis_at" TIMESTAMP(3),
  "resolved_at" TIMESTAMP(3),
  "cancelled_at" TIMESTAMP(3),
  "cancel_reason" TEXT,
  "first_response_minutes" INTEGER NOT NULL,
  "diagnosis_minutes" INTEGER,
  "resolution_minutes" INTEGER NOT NULL,
  "after_hours" BOOLEAN NOT NULL DEFAULT false,
  "policy_snapshot" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sla_tickets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "sla_pauses" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "ticket_id" TEXT NOT NULL,
  "reason" "SlaPauseReason" NOT NULL,
  "note" TEXT,
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ended_at" TIMESTAMP(3),
  "started_by_id" TEXT,
  "ended_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sla_pauses_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "sla_events" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "ticket_id" TEXT NOT NULL,
  "type" "SlaEventType" NOT NULL,
  "milestone" "SlaMilestone",
  "actor_id" TEXT,
  "detail" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sla_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "sla_protocol_sequences" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "day_key" TEXT NOT NULL,
  "last_value" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sla_protocol_sequences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sla_policies_tenant_id_customer_kind_priority_key"
  ON "sla_policies"("tenant_id", "customer_kind", "priority");
CREATE INDEX IF NOT EXISTS "sla_policies_tenant_id_idx" ON "sla_policies"("tenant_id");
CREATE UNIQUE INDEX IF NOT EXISTS "sla_tickets_tenant_id_protocol_key"
  ON "sla_tickets"("tenant_id", "protocol");
CREATE INDEX IF NOT EXISTS "sla_tickets_tenant_id_idx" ON "sla_tickets"("tenant_id");
CREATE INDEX IF NOT EXISTS "sla_tickets_tenant_id_status_idx"
  ON "sla_tickets"("tenant_id", "status");
CREATE INDEX IF NOT EXISTS "sla_tickets_tenant_id_assigned_to_id_status_idx"
  ON "sla_tickets"("tenant_id", "assigned_to_id", "status");
CREATE INDEX IF NOT EXISTS "sla_tickets_tenant_id_company_id_opened_at_idx"
  ON "sla_tickets"("tenant_id", "company_id", "opened_at");
CREATE INDEX IF NOT EXISTS "sla_tickets_tenant_id_opened_at_idx"
  ON "sla_tickets"("tenant_id", "opened_at");
CREATE INDEX IF NOT EXISTS "sla_pauses_tenant_id_idx" ON "sla_pauses"("tenant_id");
CREATE INDEX IF NOT EXISTS "sla_pauses_tenant_id_ticket_id_idx"
  ON "sla_pauses"("tenant_id", "ticket_id");
CREATE INDEX IF NOT EXISTS "sla_events_tenant_id_idx" ON "sla_events"("tenant_id");
CREATE INDEX IF NOT EXISTS "sla_events_tenant_id_ticket_id_created_at_idx"
  ON "sla_events"("tenant_id", "ticket_id", "created_at");
-- Deduplicação de alerta: um ALERT_50/ALERT_80/BREACHED por marco/atendimento.
CREATE UNIQUE INDEX IF NOT EXISTS "sla_events_alert_dedup_key"
  ON "sla_events"("ticket_id", "type", "milestone")
  WHERE "type" IN ('ALERT_50', 'ALERT_80', 'BREACHED');
CREATE UNIQUE INDEX IF NOT EXISTS "sla_protocol_sequences_tenant_id_day_key_key"
  ON "sla_protocol_sequences"("tenant_id", "day_key");
CREATE INDEX IF NOT EXISTS "sla_protocol_sequences_tenant_id_idx"
  ON "sla_protocol_sequences"("tenant_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sla_policies_tenant_id_fkey') THEN
    ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sla_tickets_tenant_id_fkey') THEN
    ALTER TABLE "sla_tickets" ADD CONSTRAINT "sla_tickets_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sla_pauses_tenant_id_fkey') THEN
    ALTER TABLE "sla_pauses" ADD CONSTRAINT "sla_pauses_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sla_pauses_ticket_id_fkey') THEN
    ALTER TABLE "sla_pauses" ADD CONSTRAINT "sla_pauses_ticket_id_fkey"
      FOREIGN KEY ("ticket_id") REFERENCES "sla_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sla_events_tenant_id_fkey') THEN
    ALTER TABLE "sla_events" ADD CONSTRAINT "sla_events_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sla_events_ticket_id_fkey') THEN
    ALTER TABLE "sla_events" ADD CONSTRAINT "sla_events_ticket_id_fkey"
      FOREIGN KEY ("ticket_id") REFERENCES "sla_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sla_protocol_sequences_tenant_id_fkey') THEN
    ALTER TABLE "sla_protocol_sequences" ADD CONSTRAINT "sla_protocol_sequences_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS desde o nascimento: isolamento por tenant em todas as tabelas novas,
-- mesmo padrão de 20261224010000_field_execution_rls.
DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'sla_policies',
    'sla_tickets',
    'sla_pauses',
    'sla_events',
    'sla_protocol_sequences'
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
