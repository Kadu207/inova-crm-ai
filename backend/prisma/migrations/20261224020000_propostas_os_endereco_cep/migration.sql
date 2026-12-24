-- BuscaCEP em propostas/OS: snapshot do endereco do cliente.
-- Aditiva e anulavel: linhas existentes intactas. As tabelas ja nasceram
-- com RLS + politica tenant_isolation (20261224010000_propostas_os);
-- colunas novas herdam a politica da tabela, sem tabela nova.

ALTER TABLE "proposals"
ADD COLUMN "client_postal_code" TEXT,
ADD COLUMN "client_address_line" TEXT,
ADD COLUMN "client_address_number" TEXT,
ADD COLUMN "client_address_complement" TEXT,
ADD COLUMN "client_neighborhood" TEXT,
ADD COLUMN "client_city" TEXT,
ADD COLUMN "client_state" TEXT;

ALTER TABLE "service_orders"
ADD COLUMN "client_postal_code" TEXT,
ADD COLUMN "client_address_line" TEXT,
ADD COLUMN "client_address_number" TEXT,
ADD COLUMN "client_address_complement" TEXT,
ADD COLUMN "client_neighborhood" TEXT,
ADD COLUMN "client_city" TEXT,
ADD COLUMN "client_state" TEXT;
