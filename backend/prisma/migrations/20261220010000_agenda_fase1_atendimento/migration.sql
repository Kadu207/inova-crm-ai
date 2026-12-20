-- Agenda fase 1 (atendimentos técnicos): additive model extension.
-- Existing CRM/Google/Outlook events keep working: every new column is
-- nullable or has a safe default (status CONFIRMED, priority MEDIUM,
-- travel 0), so no backfill is required and sync is untouched.

-- CreateEnum
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CalendarEventStatus') THEN
    CREATE TYPE "CalendarEventStatus" AS ENUM (
      'REQUESTED', 'CONFIRMED', 'EN_ROUTE', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CalendarServiceType') THEN
    CREATE TYPE "CalendarServiceType" AS ENUM (
      'INSTALLATION', 'MAINTENANCE', 'TECHNICAL_VISIT', 'QUOTE',
      'FOLLOW_UP', 'BLOCK', 'OTHER'
    );
  END IF;
END $$;

-- AlterTable
ALTER TABLE "calendar_events"
  ADD COLUMN IF NOT EXISTS "status" "CalendarEventStatus" NOT NULL DEFAULT 'CONFIRMED',
  ADD COLUMN IF NOT EXISTS "service_type" "CalendarServiceType",
  ADD COLUMN IF NOT EXISTS "priority" "TaskPriority" NOT NULL DEFAULT 'MEDIUM',
  ADD COLUMN IF NOT EXISTS "address" TEXT,
  ADD COLUMN IF NOT EXISTS "travel_minutes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "created_by_id" TEXT,
  ADD COLUMN IF NOT EXISTS "updated_by_id" TEXT,
  ADD COLUMN IF NOT EXISTS "cancelled_at" TIMESTAMP(3);

-- lead_id / task_id / assigned_to_id were loose IDs with no FK and no
-- existence check, so orphan references may exist. Null them out before
-- adding the formal relations, otherwise FK creation would fail and
-- block the deploy. Events themselves are preserved.
UPDATE "calendar_events" e SET "lead_id" = NULL
  WHERE e."lead_id" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "leads" l WHERE l."id" = e."lead_id");
UPDATE "calendar_events" e SET "task_id" = NULL
  WHERE e."task_id" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "tasks" t WHERE t."id" = e."task_id");
UPDATE "calendar_events" e SET "assigned_to_id" = NULL
  WHERE e."assigned_to_id" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = e."assigned_to_id");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_lead_id_fkey') THEN
    ALTER TABLE "calendar_events"
      ADD CONSTRAINT "calendar_events_lead_id_fkey"
      FOREIGN KEY ("lead_id") REFERENCES "leads"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_task_id_fkey') THEN
    ALTER TABLE "calendar_events"
      ADD CONSTRAINT "calendar_events_task_id_fkey"
      FOREIGN KEY ("task_id") REFERENCES "tasks"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_assigned_to_id_fkey') THEN
    ALTER TABLE "calendar_events"
      ADD CONSTRAINT "calendar_events_assigned_to_id_fkey"
      FOREIGN KEY ("assigned_to_id") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_created_by_id_fkey') THEN
    ALTER TABLE "calendar_events"
      ADD CONSTRAINT "calendar_events_created_by_id_fkey"
      FOREIGN KEY ("created_by_id") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_updated_by_id_fkey') THEN
    ALTER TABLE "calendar_events"
      ADD CONSTRAINT "calendar_events_updated_by_id_fkey"
      FOREIGN KEY ("updated_by_id") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "calendar_events_tenant_id_assigned_to_id_starts_at_idx"
  ON "calendar_events"("tenant_id", "assigned_to_id", "starts_at");
CREATE INDEX IF NOT EXISTS "calendar_events_tenant_id_status_idx"
  ON "calendar_events"("tenant_id", "status");
