-- Propostas comerciais e Ordens de Servico (docs/spec-propostas-os.md).
-- Aditiva: colunas novas anulaveis/com default em proposals (linhas
-- existentes intactas), enums novos e 5 tabelas novas, cada uma nascendo
-- com RLS + politica de isolamento por tenant nesta mesma migration.
-- Gerada por `prisma migrate diff` entre o schema anterior e o novo;
-- bloco de RLS acrescentado ao final seguindo o padrao existente.

-- CreateEnum
CREATE TYPE "ProposalItemKind" AS ENUM ('EQUIPMENT', 'SERVICE', 'OPTIONAL');

-- CreateEnum
CREATE TYPE "ServiceOrderStatus" AS ENUM ('OPEN', 'SCHEDULED', 'IN_PROGRESS', 'WAITING_PART', 'WAITING_APPROVAL', 'COMPLETED', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ServiceOrderType" AS ENUM ('INSTALLATION', 'CORRECTIVE_MAINTENANCE', 'PREVENTIVE_MAINTENANCE', 'TECHNICAL_VISIT', 'MONTHLY_CONTRACT', 'WARRANTY', 'OTHER');

-- CreateEnum
CREATE TYPE "ServiceOrderLocation" AS ENUM ('CLIENT_SITE', 'LAB', 'REMOTE');

-- CreateEnum
CREATE TYPE "ServiceOrderItemKind" AS ENUM ('SERVICE', 'MATERIAL', 'EQUIPMENT');

-- CreateEnum
CREATE TYPE "ServiceOrderEntryStatus" AS ENUM ('COMPLETED', 'PENDING', 'WAITING_PART', 'WAITING_APPROVAL', 'RETURN');

-- CreateEnum
CREATE TYPE "DocumentSequenceKind" AS ENUM ('PROPOSAL', 'SERVICE_ORDER');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ProposalStatus" ADD VALUE 'PENDING_APPROVAL';
ALTER TYPE "ProposalStatus" ADD VALUE 'APPROVED';
ALTER TYPE "ProposalStatus" ADD VALUE 'CANCELLED';

-- AlterTable
ALTER TABLE "proposals" ADD COLUMN     "acceptance_token_expires_at" TIMESTAMP(3),
ADD COLUMN     "acceptance_token_hash" TEXT,
ADD COLUMN     "accepted_at" TIMESTAMP(3),
ADD COLUMN     "accepted_by_document" TEXT,
ADD COLUMN     "accepted_by_name" TEXT,
ADD COLUMN     "approval_note" TEXT,
ADD COLUMN     "approved_at" TIMESTAMP(3),
ADD COLUMN     "approved_by_id" TEXT,
ADD COLUMN     "contact_id" TEXT,
ADD COLUMN     "created_by_id" TEXT,
ADD COLUMN     "discount_value" DECIMAL(15,2) NOT NULL DEFAULT 0,
ADD COLUMN     "execution_deadline" TEXT,
ADD COLUMN     "lead_id" TEXT,
ADD COLUMN     "number" TEXT,
ADD COLUMN     "objective" TEXT,
ADD COLUMN     "optionals_total" DECIMAL(15,2) NOT NULL DEFAULT 0,
ADD COLUMN     "out_of_scope" TEXT,
ADD COLUMN     "payment_terms" TEXT,
ADD COLUMN     "rejected_at" TIMESTAMP(3),
ADD COLUMN     "rejection_reason" TEXT,
ADD COLUMN     "schedule_summary" TEXT,
ADD COLUMN     "scope" TEXT,
ADD COLUMN     "sent_at" TIMESTAMP(3),
ADD COLUMN     "submitted_at" TIMESTAMP(3),
ADD COLUMN     "subtotal_equipment" DECIMAL(15,2) NOT NULL DEFAULT 0,
ADD COLUMN     "subtotal_services" DECIMAL(15,2) NOT NULL DEFAULT 0,
ADD COLUMN     "total_cost" DECIMAL(15,2) NOT NULL DEFAULT 0,
ADD COLUMN     "updated_by_id" TEXT,
ADD COLUMN     "warranty_terms" TEXT;

-- CreateTable
CREATE TABLE "proposal_items" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "proposal_id" TEXT NOT NULL,
    "kind" "ProposalItemKind" NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL DEFAULT 1,
    "unit_value" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "unit_cost" DECIMAL(15,2),
    "total_value" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "optional_accepted" BOOLEAN NOT NULL DEFAULT false,
    "product_id" TEXT,
    "service_id" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proposal_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_orders" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "number" TEXT,
    "proposal_id" TEXT,
    "lead_id" TEXT,
    "company_id" TEXT,
    "contact_id" TEXT,
    "calendar_event_id" TEXT,
    "assigned_to_id" TEXT,
    "title" TEXT NOT NULL,
    "status" "ServiceOrderStatus" NOT NULL DEFAULT 'OPEN',
    "type" "ServiceOrderType" NOT NULL DEFAULT 'OTHER',
    "priority" "TaskPriority" NOT NULL DEFAULT 'MEDIUM',
    "location" "ServiceOrderLocation" NOT NULL DEFAULT 'CLIENT_SITE',
    "areas" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "problem" TEXT,
    "diagnosis" TEXT,
    "observations" TEXT,
    "checklist" JSONB,
    "photo_urls" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "labor_total" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "materials_total" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "travel_value" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "subtotal" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "discount_percent" DECIMAL(5,2),
    "discount_value" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "total_value" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "approved_total_value" DECIMAL(15,2),
    "total_cost" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "payment_method" "PaymentMethod",
    "pix_key" TEXT,
    "pix_beneficiary" TEXT,
    "due_date" TIMESTAMP(3),
    "warranty_days" INTEGER,
    "warranty_terms" TEXT,
    "scheduled_for" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "acceptance_token_hash" TEXT,
    "acceptance_token_expires_at" TIMESTAMP(3),
    "accepted_at" TIMESTAMP(3),
    "accepted_by_name" TEXT,
    "accepted_by_document" TEXT,
    "created_by_id" TEXT,
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_order_items" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "service_order_id" TEXT NOT NULL,
    "kind" "ServiceOrderItemKind" NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL DEFAULT 1,
    "unit_value" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "unit_cost" DECIMAL(15,2),
    "total_value" DECIMAL(15,2) NOT NULL DEFAULT 0,
    "brand_model" TEXT,
    "serial_number" TEXT,
    "accessories" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_order_entries" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "service_order_id" TEXT NOT NULL,
    "technician_id" TEXT,
    "entry_date" TIMESTAMP(3) NOT NULL,
    "arrived_at" TIMESTAMP(3),
    "left_at" TIMESTAMP(3),
    "status" "ServiceOrderEntryStatus" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_order_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_sequences" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "kind" "DocumentSequenceKind" NOT NULL,
    "year" INTEGER NOT NULL,
    "last_value" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_sequences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "proposal_items_tenant_id_idx" ON "proposal_items"("tenant_id");

-- CreateIndex
CREATE INDEX "proposal_items_tenant_id_proposal_id_idx" ON "proposal_items"("tenant_id", "proposal_id");

-- CreateIndex
CREATE UNIQUE INDEX "service_orders_proposal_id_key" ON "service_orders"("proposal_id");

-- CreateIndex
CREATE INDEX "service_orders_tenant_id_idx" ON "service_orders"("tenant_id");

-- CreateIndex
CREATE INDEX "service_orders_tenant_id_status_idx" ON "service_orders"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "service_orders_tenant_id_assigned_to_id_idx" ON "service_orders"("tenant_id", "assigned_to_id");

-- CreateIndex
CREATE INDEX "service_orders_tenant_id_lead_id_idx" ON "service_orders"("tenant_id", "lead_id");

-- CreateIndex
CREATE INDEX "service_orders_acceptance_token_hash_idx" ON "service_orders"("acceptance_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "service_orders_tenant_id_number_key" ON "service_orders"("tenant_id", "number");

-- CreateIndex
CREATE INDEX "service_order_items_tenant_id_idx" ON "service_order_items"("tenant_id");

-- CreateIndex
CREATE INDEX "service_order_items_tenant_id_service_order_id_idx" ON "service_order_items"("tenant_id", "service_order_id");

-- CreateIndex
CREATE INDEX "service_order_entries_tenant_id_idx" ON "service_order_entries"("tenant_id");

-- CreateIndex
CREATE INDEX "service_order_entries_tenant_id_service_order_id_idx" ON "service_order_entries"("tenant_id", "service_order_id");

-- CreateIndex
CREATE INDEX "document_sequences_tenant_id_idx" ON "document_sequences"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_sequences_tenant_id_kind_year_key" ON "document_sequences"("tenant_id", "kind", "year");

-- CreateIndex
CREATE INDEX "proposals_tenant_id_status_idx" ON "proposals"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "proposals_tenant_id_lead_id_idx" ON "proposals"("tenant_id", "lead_id");

-- CreateIndex
CREATE INDEX "proposals_acceptance_token_hash_idx" ON "proposals"("acceptance_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "proposals_tenant_id_number_key" ON "proposals"("tenant_id", "number");

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposal_items" ADD CONSTRAINT "proposal_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposal_items" ADD CONSTRAINT "proposal_items_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "proposals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposal_items" ADD CONSTRAINT "proposal_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposal_items" ADD CONSTRAINT "proposal_items_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "proposals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_calendar_event_id_fkey" FOREIGN KEY ("calendar_event_id") REFERENCES "calendar_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_assigned_to_id_fkey" FOREIGN KEY ("assigned_to_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order_items" ADD CONSTRAINT "service_order_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order_items" ADD CONSTRAINT "service_order_items_service_order_id_fkey" FOREIGN KEY ("service_order_id") REFERENCES "service_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order_entries" ADD CONSTRAINT "service_order_entries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order_entries" ADD CONSTRAINT "service_order_entries_service_order_id_fkey" FOREIGN KEY ("service_order_id") REFERENCES "service_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order_entries" ADD CONSTRAINT "service_order_entries_technician_id_fkey" FOREIGN KEY ("technician_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_sequences" ADD CONSTRAINT "document_sequences_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS tenant isolation (spec-propostas-os): toda tabela nova nasce com
-- ENABLE + FORCE + politica tenant_isolation via app.tenant_id.
DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'proposal_items',
    'service_orders',
    'service_order_items',
    'service_order_entries',
    'document_sequences'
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
  END LOOP;
END $$;
