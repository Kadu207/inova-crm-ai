-- Spec 076 Fatia 0 — cadastro de cliente PF/PJ em contacts.
-- Aditiva e anulável: linhas existentes intactas. `contacts` já tem RLS
-- tenant_isolation (ENABLE+FORCE, app.tenant_id) desde 20260720050000_tenant_rls
-- e grants de tabela para crm_app; as colunas novas HERDAM política e grant.
-- Reusa o enum "ClientType" (Spec 072) — não recria. Sem tabela nova, sem
-- policy nova, sem backfill (campos nascem nulos, preenchidos por uso/edição).
-- Em produção: aplicar como dono/superuser + `prisma migrate resolve --applied`
-- (tabelas CRM são do `inova`; crm_app é NOSUPERUSER/NOBYPASSRLS — baseline).

ALTER TABLE "contacts"
  ADD COLUMN IF NOT EXISTS "person_type" "ClientType",
  ADD COLUMN IF NOT EXISTS "document" TEXT,
  ADD COLUMN IF NOT EXISTS "instagram" TEXT,
  ADD COLUMN IF NOT EXISTS "phone_secondary" TEXT,
  ADD COLUMN IF NOT EXISTS "whatsapp" TEXT;

-- Grant defensivo (no-op se já coberto por grant de tabela a crm_app).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "contacts" TO "crm_app";
  END IF;
END $$;
