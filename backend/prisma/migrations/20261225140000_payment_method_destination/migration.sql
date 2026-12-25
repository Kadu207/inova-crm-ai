-- Spec 054: forma de pagamento (dinheiro/Pix/conta) + conta destino.
-- Tabela payments já tem RLS forçada; coluna nova herda a política.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'CASH';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "destination_account" TEXT;
