-- Spec 076 Fatia 1 — Busca Global de Clientes.
-- Índices de expressão para autocomplete por trecho (acento-insensível),
-- SEM colunas novas (schema Prisma intacto; linhas existentes cobertas na
-- hora do CREATE INDEX). Aditivo e idempotente. `contacts` já tem RLS
-- tenant_isolation (20260720050000_tenant_rls) — índices NÃO alteram a policy.

-- Extensões contrib (dono do banco): casamento por trigrama + remoção de acento.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- unaccent() é STABLE; wrapper IMMUTABLE (padrão conhecido) para poder indexar
-- a expressão do nome.
CREATE OR REPLACE FUNCTION immutable_unaccent(text)
  RETURNS text
  LANGUAGE sql
  IMMUTABLE
  PARALLEL SAFE
  RETURNS NULL ON NULL INPUT
AS $func$
  SELECT unaccent('unaccent', $1)
$func$;

-- Índices de expressão GIN trigrama, parciais (só contatos vivos), espelhando
-- EXATAMENTE as expressões usadas na query do service (contacts.service.ts).
CREATE INDEX IF NOT EXISTS "idx_contacts_search_name"
  ON "contacts" USING gin (lower(immutable_unaccent(coalesce(name, ''))) gin_trgm_ops)
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "idx_contacts_search_document"
  ON "contacts" USING gin (regexp_replace(coalesce(document, ''), '[^0-9]', '', 'g') gin_trgm_ops)
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "idx_contacts_search_email"
  ON "contacts" USING gin (lower(coalesce(email, '')) gin_trgm_ops)
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "idx_contacts_search_phone"
  ON "contacts" USING gin (
    (regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') || ' ' ||
     regexp_replace(coalesce(phone_secondary, ''), '[^0-9]', '', 'g') || ' ' ||
     regexp_replace(coalesce(whatsapp, ''), '[^0-9]', '', 'g')) gin_trgm_ops
  )
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "idx_contacts_search_instagram"
  ON "contacts" USING gin (lower(coalesce(instagram, '')) gin_trgm_ops)
  WHERE "deleted_at" IS NULL;
