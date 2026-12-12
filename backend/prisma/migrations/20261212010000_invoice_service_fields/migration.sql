-- Service jobs recorded as invoices: client, place and description.

ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "client_name" TEXT;
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "location" TEXT;
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "description" TEXT;
