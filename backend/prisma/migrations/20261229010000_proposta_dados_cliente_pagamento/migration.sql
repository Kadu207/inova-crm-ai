-- Spec 072 — dados do cliente (PF/PJ) e forma de pagamento na proposta/OS.
-- Aditiva e anulável: linhas existentes intactas. As tabelas já têm RLS
-- tenant_isolation (FORCE) e grants de tabela para crm_app; colunas novas
-- herdam política e grant, sem tabela nova e sem re-grant.

-- Novo valor do enum existente (débito). ADD VALUE não pode ser usado na
-- mesma transação em que é criado; aqui ele só é criado, nunca usado.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'DEBIT_CARD';

CREATE TYPE "ClientType" AS ENUM ('PF', 'PJ');
CREATE TYPE "PaymentFeeBearer" AS ENUM ('CLIENT', 'COMPANY');

ALTER TABLE "proposals"
ADD COLUMN "client_type" "ClientType",
ADD COLUMN "client_name" TEXT,
ADD COLUMN "client_document" TEXT,
ADD COLUMN "client_contact_name" TEXT,
ADD COLUMN "client_phone" TEXT,
ADD COLUMN "client_whatsapp" TEXT,
ADD COLUMN "client_email" TEXT,
ADD COLUMN "payment_method" "PaymentMethod",
ADD COLUMN "payment_installments" INTEGER,
ADD COLUMN "payment_card_fee_percent" DECIMAL(5, 2),
ADD COLUMN "payment_fee_bearer" "PaymentFeeBearer";

ALTER TABLE "service_orders"
ADD COLUMN "client_type" "ClientType",
ADD COLUMN "client_name" TEXT,
ADD COLUMN "client_document" TEXT,
ADD COLUMN "client_contact_name" TEXT,
ADD COLUMN "client_phone" TEXT,
ADD COLUMN "client_whatsapp" TEXT,
ADD COLUMN "client_email" TEXT,
ADD COLUMN "payment_installments" INTEGER,
ADD COLUMN "payment_card_fee_percent" DECIMAL(5, 2),
ADD COLUMN "payment_fee_bearer" "PaymentFeeBearer";

-- Backfill seguro: preenche só campos nulos a partir de empresa/contato
-- vinculados (direto ou via lead). Órfã sem vínculo continua incompleta —
-- o portão do backend lista o que falta; nada é inventado.
-- Roda tenant a tenant com app.tenant_id para respeitar o RLS FORCE mesmo
-- se o papel da migration não for superusuário.
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT "id" FROM "tenants" LOOP
    PERFORM set_config('app.tenant_id', t."id", true);

    -- Empresa vinculada ⇒ PJ + nome + documento (propostas e OS).
    UPDATE "proposals" p
    SET "client_type" = COALESCE(p."client_type", 'PJ'::"ClientType"),
        "client_name" = COALESCE(p."client_name", co."name"),
        "client_document" = COALESCE(p."client_document", co."document")
    FROM "companies" co
    WHERE p."tenant_id" = t."id"
      AND co."id" = COALESCE(
        p."company_id",
        (SELECT l."company_id" FROM "leads" l WHERE l."id" = p."lead_id")
      );

    UPDATE "service_orders" o
    SET "client_type" = COALESCE(o."client_type", 'PJ'::"ClientType"),
        "client_name" = COALESCE(o."client_name", co."name"),
        "client_document" = COALESCE(o."client_document", co."document")
    FROM "companies" co
    WHERE o."tenant_id" = t."id"
      AND co."id" = COALESCE(
        o."company_id",
        (SELECT l."company_id" FROM "leads" l WHERE l."id" = o."lead_id")
      );

    -- Contato vinculado ⇒ responsável/e-mail/telefone/WhatsApp.
    -- WhatsApp só quando o id externo é telefone (dígitos, com ou sem
    -- sufixo de JID); BSUID/Telegram não viram telefone.
    UPDATE "proposals" p
    SET "client_contact_name" = COALESCE(p."client_contact_name", ct."name"),
        "client_email" = COALESCE(p."client_email", ct."email"),
        "client_phone" = COALESCE(p."client_phone", ct."phone"),
        "client_whatsapp" = COALESCE(
          p."client_whatsapp",
          CASE
            WHEN ct."whatsapp_external_id" ~ '^[0-9]{10,13}(@.*)?$'
            THEN regexp_replace(
              regexp_replace(ct."whatsapp_external_id", '@.*$', ''),
              '^55([0-9]{10,11})$', '\1'
            )
          END
        )
    FROM "contacts" ct
    WHERE p."tenant_id" = t."id"
      AND ct."id" = COALESCE(
        p."contact_id",
        (SELECT l."contact_id" FROM "leads" l WHERE l."id" = p."lead_id")
      );

    UPDATE "service_orders" o
    SET "client_contact_name" = COALESCE(o."client_contact_name", ct."name"),
        "client_email" = COALESCE(o."client_email", ct."email"),
        "client_phone" = COALESCE(o."client_phone", ct."phone"),
        "client_whatsapp" = COALESCE(
          o."client_whatsapp",
          CASE
            WHEN ct."whatsapp_external_id" ~ '^[0-9]{10,13}(@.*)?$'
            THEN regexp_replace(
              regexp_replace(ct."whatsapp_external_id", '@.*$', ''),
              '^55([0-9]{10,11})$', '\1'
            )
          END
        )
    FROM "contacts" ct
    WHERE o."tenant_id" = t."id"
      AND ct."id" = COALESCE(
        o."contact_id",
        (SELECT l."contact_id" FROM "leads" l WHERE l."id" = o."lead_id")
      );

    -- Sem empresa e com contato ⇒ PF com o nome do contato.
    UPDATE "proposals"
    SET "client_type" = 'PF'::"ClientType",
        "client_name" = COALESCE("client_name", "client_contact_name")
    WHERE "tenant_id" = t."id"
      AND "client_type" IS NULL
      AND "client_contact_name" IS NOT NULL;

    UPDATE "service_orders"
    SET "client_type" = 'PF'::"ClientType",
        "client_name" = COALESCE("client_name", "client_contact_name")
    WHERE "tenant_id" = t."id"
      AND "client_type" IS NULL
      AND "client_contact_name" IS NOT NULL;
  END LOOP;
END $$;
