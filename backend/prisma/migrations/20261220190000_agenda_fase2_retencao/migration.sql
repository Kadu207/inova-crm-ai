-- Agenda fase 2 (PR 4): retention deadline as a real column so the
-- expiration cron and the public grid can query it instead of parsing
-- notes. Nullable: only pending public requests carry a deadline.
ALTER TABLE "calendar_events" ADD COLUMN "retention_expires_at" TIMESTAMP(3);

-- Backfill requests created by PR 3, which stored the deadline in notes
-- ("Retenção até: <ISO>").
UPDATE "calendar_events"
SET "retention_expires_at" = (substring("notes" FROM 'Retenção até: ([0-9T:.Z+-]+)'))::timestamp
WHERE "status" = 'REQUESTED'
  AND "notes" LIKE '%Retenção até:%';

CREATE INDEX "calendar_events_tenant_id_status_retention_expires_at_idx"
  ON "calendar_events"("tenant_id", "status", "retention_expires_at");
