-- Spec 073: pelo menos dois meios de pagamento. Coluna JSON anulável em
-- tabelas existentes com RLS tenant_isolation (herda política/grants).
ALTER TABLE "proposals" ADD COLUMN IF NOT EXISTS "payment_options" JSONB;
ALTER TABLE "service_orders" ADD COLUMN IF NOT EXISTS "payment_options" JSONB;
-- Backfill só do meio singular existente (1 opção); não inventa o segundo.
UPDATE "proposals" SET "payment_options" = jsonb_build_array(jsonb_build_object(
  'method', "payment_method"::text,
  'installments', COALESCE("payment_installments", 1),
  'cardFeePercent', "payment_card_fee_percent",
  'feeBearer', "payment_fee_bearer"::text))
WHERE "payment_options" IS NULL AND "payment_method" IS NOT NULL;
UPDATE "service_orders" SET "payment_options" = jsonb_build_array(jsonb_build_object(
  'method', "payment_method"::text,
  'installments', COALESCE("payment_installments", 1),
  'cardFeePercent', "payment_card_fee_percent",
  'feeBearer', "payment_fee_bearer"::text))
WHERE "payment_options" IS NULL AND "payment_method" IS NOT NULL;
