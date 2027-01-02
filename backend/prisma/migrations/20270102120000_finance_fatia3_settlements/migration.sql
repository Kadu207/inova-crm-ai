-- Spec 071 fatia 3a — Baixas + formas de pagamento (maquininha).
--
-- Migration ADITIVA e IDEMPOTENTE: NÃO altera invoices/payments/finance_entries
-- (a ligação comercial proposta/OS/fatura e o espelho de baixa são a fatia 3b).
-- Cria finance_settlements (baixa total/parcial de lançamento/parcela, com forma
-- de pagamento, conta/caixa, taxa/líquido de maquininha e estorno que não apaga)
-- e finance_card_fee_rules (taxas da maquininha por bandeira × método × parcelas).
-- Cada tabela nova nasce com RLS ativa/forçada, política tenant_isolation e
-- grants mínimos ao crm_app, na MESMA migration (regra permanente). Migration
-- roda como dono (inova); API roda como crm_app (NOSUPERUSER/NOBYPASSRLS).
-- Dinheiro em DECIMAL(15,2), nunca ponto flutuante. Enum PaymentMethod já tem
-- CREDIT_CARD/DEBIT_CARD (nada a criar).

-- ─── Tabelas ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "finance_card_fee_rules" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "brand" TEXT NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "installments" INTEGER NOT NULL,
  "fee_percent" DECIMAL(5,2) NOT NULL,
  "settlement_days" INTEGER NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "finance_card_fee_rules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "finance_settlements" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "entry_id" TEXT NOT NULL,
  "installment_id" TEXT,
  "account_id" TEXT NOT NULL,
  "amount" DECIMAL(15,2) NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "destination_account" TEXT,
  "fee_amount" DECIMAL(15,2) NOT NULL DEFAULT 0,
  "net_amount" DECIMAL(15,2) NOT NULL,
  "card_fee_rule_id" TEXT,
  "card_brand" TEXT,
  "card_installments" INTEGER,
  "expected_settlement_date" TIMESTAMP(3),
  "reference" TEXT,
  "reversed" BOOLEAN NOT NULL DEFAULT false,
  "reversed_at" TIMESTAMP(3),
  "reversed_by_id" TEXT,
  "settled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "finance_settlements_pkey" PRIMARY KEY ("id")
);

-- ─── Índices e uniques ───────────────────────────────────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS "finance_card_fee_rules_tenant_id_brand_method_installments_key"
  ON "finance_card_fee_rules"("tenant_id", "brand", "method", "installments");
CREATE UNIQUE INDEX IF NOT EXISTS "finance_card_fee_rules_tenant_id_id_key" ON "finance_card_fee_rules"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "finance_card_fee_rules_tenant_id_idx" ON "finance_card_fee_rules"("tenant_id");
CREATE INDEX IF NOT EXISTS "finance_card_fee_rules_tenant_id_active_idx" ON "finance_card_fee_rules"("tenant_id", "active");

CREATE UNIQUE INDEX IF NOT EXISTS "finance_settlements_tenant_id_id_key" ON "finance_settlements"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "finance_settlements_tenant_id_idx" ON "finance_settlements"("tenant_id");
CREATE INDEX IF NOT EXISTS "finance_settlements_tenant_id_entry_id_idx" ON "finance_settlements"("tenant_id", "entry_id");
CREATE INDEX IF NOT EXISTS "finance_settlements_tenant_id_installment_id_idx" ON "finance_settlements"("tenant_id", "installment_id");
CREATE INDEX IF NOT EXISTS "finance_settlements_tenant_id_account_id_idx" ON "finance_settlements"("tenant_id", "account_id");
CREATE INDEX IF NOT EXISTS "finance_settlements_tenant_id_settled_at_idx" ON "finance_settlements"("tenant_id", "settled_at");
CREATE INDEX IF NOT EXISTS "finance_settlements_tenant_id_reversed_idx" ON "finance_settlements"("tenant_id", "reversed");

-- ─── CHECKs: dinheiro e estados sãos mesmo fora da API ───────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_settlements_amounts_sane') THEN
    ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_amounts_sane"
      CHECK (
        "amount" > 0
        AND "fee_amount" >= 0
        AND "net_amount" >= 0
        AND "net_amount" = "amount" - "fee_amount"
        AND ("card_installments" IS NULL OR "card_installments" >= 1)
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_card_fee_rules_sane') THEN
    ALTER TABLE "finance_card_fee_rules" ADD CONSTRAINT "finance_card_fee_rules_sane"
      CHECK (
        "installments" >= 1
        AND "fee_percent" >= 0 AND "fee_percent" <= 100
        AND "settlement_days" >= 0
        AND "method" IN ('CREDIT_CARD', 'DEBIT_CARD')
        AND length(btrim("brand")) > 0
      );
  END IF;
END $$;

-- ─── Foreign keys ────────────────────────────────────────────────────────────
-- Compostas (tenant_id, referência) → (tenant_id, id): o banco recusa
-- referência a linha de outro tenant. ON DELETE SET NULL (coluna) exige
-- PostgreSQL 15+ (produção: postgres:16) e anula só a referência, nunca o
-- tenant_id. Uniques-alvo (tenant_id, id) de users/finance_accounts/
-- finance_entries/finance_installments já existem (fatia 2); o de
-- finance_card_fee_rules é criado acima.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_card_fee_rules_tenant_id_fkey') THEN
    ALTER TABLE "finance_card_fee_rules" ADD CONSTRAINT "finance_card_fee_rules_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_card_fee_rules_created_by_id_fkey') THEN
    ALTER TABLE "finance_card_fee_rules" ADD CONSTRAINT "finance_card_fee_rules_created_by_id_fkey"
      FOREIGN KEY ("tenant_id", "created_by_id") REFERENCES "users"("tenant_id", "id") ON DELETE SET NULL ("created_by_id") ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_settlements_tenant_id_fkey') THEN
    ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_settlements_entry_id_fkey') THEN
    ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_entry_id_fkey"
      FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "finance_entries"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_settlements_installment_id_fkey') THEN
    ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_installment_id_fkey"
      FOREIGN KEY ("tenant_id", "installment_id") REFERENCES "finance_installments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_settlements_account_id_fkey') THEN
    ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_account_id_fkey"
      FOREIGN KEY ("tenant_id", "account_id") REFERENCES "finance_accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_settlements_card_fee_rule_id_fkey') THEN
    ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_card_fee_rule_id_fkey"
      FOREIGN KEY ("tenant_id", "card_fee_rule_id") REFERENCES "finance_card_fee_rules"("tenant_id", "id") ON DELETE SET NULL ("card_fee_rule_id") ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_settlements_created_by_id_fkey') THEN
    ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_created_by_id_fkey"
      FOREIGN KEY ("tenant_id", "created_by_id") REFERENCES "users"("tenant_id", "id") ON DELETE SET NULL ("created_by_id") ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_settlements_reversed_by_id_fkey') THEN
    ALTER TABLE "finance_settlements" ADD CONSTRAINT "finance_settlements_reversed_by_id_fkey"
      FOREIGN KEY ("tenant_id", "reversed_by_id") REFERENCES "users"("tenant_id", "id") ON DELETE SET NULL ("reversed_by_id") ON UPDATE CASCADE;
  END IF;
END $$;

-- ─── RLS desde o nascimento (mesmo padrão de 20261228140000_finance_fatia2) ──
DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'finance_card_fee_rules',
    'finance_settlements'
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
