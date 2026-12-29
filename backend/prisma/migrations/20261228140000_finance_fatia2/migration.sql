-- Spec 071 fatia 2 — Financeiro de gestão: contas/caixas, plano de contas,
-- centros de custo, lançamentos a pagar/receber, parcelas e permissões
-- financeiras granulares por usuário.
--
-- Migration ADITIVA e IDEMPOTENTE: não altera invoices/payments nem qualquer
-- tabela existente. Cada tabela nova nasce com RLS ativa/forçada, política
-- tenant_isolation e grants mínimos ao papel restrito da API (crm_app), na
-- MESMA migration (regra permanente). Migration roda como dono; API roda como
-- crm_app (NOSUPERUSER/NOBYPASSRLS). Dinheiro em DECIMAL(15,2), nunca ponto flutuante.

-- ─── Tipos enum ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FinanceAccountKind') THEN
    CREATE TYPE "FinanceAccountKind" AS ENUM ('CHECKING', 'SAVINGS', 'INVESTMENT', 'DIGITAL_WALLET', 'CASH_DRAWER');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ChartAccountType') THEN
    CREATE TYPE "ChartAccountType" AS ENUM ('REVENUE', 'COST', 'EXPENSE', 'TAX', 'INVESTMENT', 'TRANSFER', 'ASSET', 'LIABILITY');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FinanceDirection') THEN
    CREATE TYPE "FinanceDirection" AS ENUM ('RECEIVABLE', 'PAYABLE');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FinanceEntryStatus') THEN
    CREATE TYPE "FinanceEntryStatus" AS ENUM ('OPEN', 'PARTIAL', 'SETTLED', 'OVERDUE', 'CANCELLED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FinanceRecurrence') THEN
    CREATE TYPE "FinanceRecurrence" AS ENUM ('NONE', 'INSTALLMENTS', 'RECURRING');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FinancePermission') THEN
    CREATE TYPE "FinancePermission" AS ENUM (
      'FIN_VIEW', 'FIN_POST', 'FIN_EDIT', 'FIN_SETTLE', 'FIN_REVERSE', 'FIN_RECONCILE',
      'FIN_CLOSE_CASH', 'FIN_MANAGE_ACCOUNTS', 'FIN_MANAGE_CHART', 'FIN_VIEW_DRE',
      'FIN_EXPORT', 'FIN_MANAGE_DDA'
    );
  END IF;
END $$;

-- ─── Tabelas ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "finance_accounts" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "kind" "FinanceAccountKind" NOT NULL,
  "bank" TEXT,
  "agency_masked" TEXT,
  "account_masked" TEXT,
  "opening_balance" DECIMAL(15,2) NOT NULL DEFAULT 0,
  "opening_balance_date" TIMESTAMP(3),
  "currency" TEXT NOT NULL DEFAULT 'BRL',
  "responsible_user_id" TEXT,
  "location" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "finance_accounts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "finance_chart_accounts" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "parent_id" TEXT,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "type" "ChartAccountType" NOT NULL,
  "is_system" BOOLEAN NOT NULL DEFAULT false,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "finance_chart_accounts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "finance_cost_centers" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "finance_cost_centers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "finance_entries" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "direction" "FinanceDirection" NOT NULL,
  "description" TEXT NOT NULL,
  "chart_account_id" TEXT NOT NULL,
  "cost_center_id" TEXT,
  "account_id" TEXT,
  "company_id" TEXT,
  "contact_id" TEXT,
  "amount" DECIMAL(15,2) NOT NULL DEFAULT 0,
  "discount" DECIMAL(15,2) NOT NULL DEFAULT 0,
  "interest_fine" DECIMAL(15,2) NOT NULL DEFAULT 0,
  "competence_date" TIMESTAMP(3) NOT NULL,
  "due_date" TIMESTAMP(3) NOT NULL,
  "status" "FinanceEntryStatus" NOT NULL DEFAULT 'OPEN',
  "recurrence" "FinanceRecurrence" NOT NULL DEFAULT 'NONE',
  "recurrence_meta" JSONB,
  "origin_type" TEXT,
  "origin_id" TEXT,
  "origin_key" TEXT,
  "created_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "finance_entries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "finance_installments" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "entry_id" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "amount" DECIMAL(15,2) NOT NULL,
  "due_date" TIMESTAMP(3) NOT NULL,
  "status" "FinanceEntryStatus" NOT NULL DEFAULT 'OPEN',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "finance_installments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "finance_user_permissions" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "permission" "FinancePermission" NOT NULL,
  "allowed" BOOLEAN NOT NULL,
  "updated_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "finance_user_permissions_pkey" PRIMARY KEY ("id")
);

-- ─── Índices e uniques ───────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS "finance_accounts_tenant_id_idx" ON "finance_accounts"("tenant_id");
CREATE INDEX IF NOT EXISTS "finance_accounts_tenant_id_active_idx" ON "finance_accounts"("tenant_id", "active");

CREATE UNIQUE INDEX IF NOT EXISTS "finance_chart_accounts_tenant_id_code_key" ON "finance_chart_accounts"("tenant_id", "code");
CREATE INDEX IF NOT EXISTS "finance_chart_accounts_tenant_id_idx" ON "finance_chart_accounts"("tenant_id");
CREATE INDEX IF NOT EXISTS "finance_chart_accounts_tenant_id_parent_id_idx" ON "finance_chart_accounts"("tenant_id", "parent_id");
CREATE INDEX IF NOT EXISTS "finance_chart_accounts_tenant_id_type_idx" ON "finance_chart_accounts"("tenant_id", "type");

CREATE UNIQUE INDEX IF NOT EXISTS "finance_cost_centers_tenant_id_code_key" ON "finance_cost_centers"("tenant_id", "code");
CREATE INDEX IF NOT EXISTS "finance_cost_centers_tenant_id_idx" ON "finance_cost_centers"("tenant_id");

CREATE UNIQUE INDEX IF NOT EXISTS "finance_entries_tenant_id_origin_key_key" ON "finance_entries"("tenant_id", "origin_key");
CREATE INDEX IF NOT EXISTS "finance_entries_tenant_id_idx" ON "finance_entries"("tenant_id");
CREATE INDEX IF NOT EXISTS "finance_entries_tenant_id_direction_status_idx" ON "finance_entries"("tenant_id", "direction", "status");
CREATE INDEX IF NOT EXISTS "finance_entries_tenant_id_due_date_idx" ON "finance_entries"("tenant_id", "due_date");
CREATE INDEX IF NOT EXISTS "finance_entries_tenant_id_competence_date_idx" ON "finance_entries"("tenant_id", "competence_date");
CREATE INDEX IF NOT EXISTS "finance_entries_tenant_id_chart_account_id_idx" ON "finance_entries"("tenant_id", "chart_account_id");

CREATE UNIQUE INDEX IF NOT EXISTS "finance_installments_tenant_id_entry_id_number_key" ON "finance_installments"("tenant_id", "entry_id", "number");
CREATE INDEX IF NOT EXISTS "finance_installments_tenant_id_idx" ON "finance_installments"("tenant_id");
CREATE INDEX IF NOT EXISTS "finance_installments_tenant_id_due_date_idx" ON "finance_installments"("tenant_id", "due_date");

CREATE UNIQUE INDEX IF NOT EXISTS "finance_user_permissions_tenant_id_user_id_permission_key" ON "finance_user_permissions"("tenant_id", "user_id", "permission");
CREATE INDEX IF NOT EXISTS "finance_user_permissions_tenant_id_idx" ON "finance_user_permissions"("tenant_id");
CREATE INDEX IF NOT EXISTS "finance_user_permissions_tenant_id_user_id_idx" ON "finance_user_permissions"("tenant_id", "user_id");

-- ─── Foreign keys ────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_accounts_tenant_id_fkey') THEN
    ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_chart_accounts_tenant_id_fkey') THEN
    ALTER TABLE "finance_chart_accounts" ADD CONSTRAINT "finance_chart_accounts_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_chart_accounts_parent_id_fkey') THEN
    ALTER TABLE "finance_chart_accounts" ADD CONSTRAINT "finance_chart_accounts_parent_id_fkey"
      FOREIGN KEY ("parent_id") REFERENCES "finance_chart_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_cost_centers_tenant_id_fkey') THEN
    ALTER TABLE "finance_cost_centers" ADD CONSTRAINT "finance_cost_centers_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_entries_tenant_id_fkey') THEN
    ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_entries_chart_account_id_fkey') THEN
    ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_chart_account_id_fkey"
      FOREIGN KEY ("chart_account_id") REFERENCES "finance_chart_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_entries_cost_center_id_fkey') THEN
    ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_cost_center_id_fkey"
      FOREIGN KEY ("cost_center_id") REFERENCES "finance_cost_centers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_entries_account_id_fkey') THEN
    ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_account_id_fkey"
      FOREIGN KEY ("account_id") REFERENCES "finance_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_installments_tenant_id_fkey') THEN
    ALTER TABLE "finance_installments" ADD CONSTRAINT "finance_installments_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_installments_entry_id_fkey') THEN
    ALTER TABLE "finance_installments" ADD CONSTRAINT "finance_installments_entry_id_fkey"
      FOREIGN KEY ("entry_id") REFERENCES "finance_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_user_permissions_tenant_id_fkey') THEN
    ALTER TABLE "finance_user_permissions" ADD CONSTRAINT "finance_user_permissions_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_user_permissions_user_id_fkey') THEN
    ALTER TABLE "finance_user_permissions" ADD CONSTRAINT "finance_user_permissions_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- ─── RLS desde o nascimento (mesmo padrão de 20261224180000_field_reminders_rls)
DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'finance_accounts',
    'finance_chart_accounts',
    'finance_cost_centers',
    'finance_entries',
    'finance_installments',
    'finance_user_permissions'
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
