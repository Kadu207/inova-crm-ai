#!/usr/bin/env bash
# setup-n8n-db-role.sh — usuario proprio do n8n no Postgres (spec 052).
#
# Cria/rotaciona N8N_DB_USER (padrao n8n_app, NOSUPERUSER/NOBYPASSRLS) e
# transfere a posse do banco n8n_crm e dos objetos que o dono tem NELE,
# objeto a objeto (spec 066). NUNCA usar REASSIGN OWNED aqui: o dono e o
# superuser bootstrap do cluster, dono tambem dos objetos do catalogo, e o
# comando sempre falha (provado em 2026-12-26). A transferencia roda dentro
# de n8n_crm: nao toca crm/chatwoot_crm. Repetir o script e idempotente
# (nada mais pertence ao dono -> transferencia vira no-op).
#
# Pre-requisitos (docs/infra-hardening-052.md):
#   1. infrastructure/.env com N8N_DB_USER + N8N_DB_PASSWORD (distinta da
#      POSTGRES_PASSWORD e da POSTGRES_APP_PASSWORD).
#   2. Backup recente do Postgres.
#   3. n8n e n8n-worker PARADOS durante a transferencia.
# Depois: recriar n8n + n8n-worker (dois composes) e validar workflows.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
ENV_FILE="${ENV_FILE:-infrastructure/.env}"
get_env() { grep "^$1=" "$ENV_FILE" | cut -d= -f2- | tr -d '\r' || true; }
PGUSER="$(get_env POSTGRES_USER)"
N8N_USER="$(get_env N8N_DB_USER)"; N8N_USER="${N8N_USER:-n8n_app}"
N8N_PASS="$(get_env N8N_DB_PASSWORD)"
N8N_DB="$(get_env N8N_DB)"; N8N_DB="${N8N_DB:-n8n_crm}"
OWNER_PASS="$(get_env POSTGRES_PASSWORD)"
APP_PASS="$(get_env POSTGRES_APP_PASSWORD)"

if [[ -z "$PGUSER" || -z "$N8N_PASS" ]]; then
  echo "Defina N8N_DB_PASSWORD em ${ENV_FILE} antes (spec 052)." >&2; exit 1
fi
# Identificadores entram interpolados no SQL: so [A-Za-z_][A-Za-z0-9_]*.
for ident in "$PGUSER" "$N8N_USER" "$N8N_DB"; do
  if [[ ! "$ident" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
    echo "Identificador invalido no ${ENV_FILE}: '${ident}' (spec 066)." >&2; exit 1
  fi
done
if [[ "$N8N_PASS" == *"'"* ]]; then
  echo "N8N_DB_PASSWORD com aspas simples nao e suportada; gere outra (spec 066)." >&2; exit 1
fi
if [[ "$N8N_PASS" == "$OWNER_PASS" || ( -n "$APP_PASS" && "$N8N_PASS" == "$APP_PASS" ) ]]; then
  echo "N8N_DB_PASSWORD precisa ser distinta das demais senhas do Postgres." >&2; exit 1
fi
if [[ "$N8N_USER" == "$PGUSER" || "$N8N_USER" == "crm_app" ]]; then
  echo "N8N_DB_USER nao pode ser o dono nem crm_app." >&2; exit 1
fi
if docker ps --format '{{.Names}}' | grep -qx 'inova-crm-n8n'; then
  echo "Pare n8n e n8n-worker antes da transferencia de posse." >&2; exit 1
fi

docker exec -i inova-crm-postgres psql -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${N8N_USER}') THEN
    CREATE ROLE "${N8N_USER}" LOGIN PASSWORD '${N8N_PASS}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  ELSE
    ALTER ROLE "${N8N_USER}" WITH LOGIN PASSWORD '${N8N_PASS}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
\$\$;
ALTER DATABASE "${N8N_DB}" OWNER TO "${N8N_USER}";
SQL

# Objetos existentes do n8n dentro de n8n_crm: transferencia objeto a
# objeto (spec 066), atomica num unico DO. Fora: schemas de sistema/temp e
# membros de extensao (extensao e membros ficam com o dono). Sequences vem
# depois das tabelas: sequence de identidade/OWNED BY acompanha a tabela,
# so as avulsas sobram para o loop de sequences. No fim, se sobrar objeto
# do dono nas classes transferidas, aborta em vez de declarar sucesso.
docker exec -i inova-crm-postgres psql -U "$PGUSER" -d "$N8N_DB" -v ON_ERROR_STOP=1 <<SQL
DO \$\$
DECLARE
  src_oid oid := (SELECT oid FROM pg_roles WHERE rolname = '${PGUSER}');
  dst text := '${N8N_USER}';
  r record;
  restantes bigint;
BEGIN
  IF src_oid IS NULL THEN
    RAISE EXCEPTION 'papel dono % nao existe', '${PGUSER}';
  END IF;

  FOR r IN
    SELECT nspname FROM pg_namespace
    WHERE nspowner = src_oid
      AND nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
      AND left(nspname, 8) <> 'pg_temp_'
      AND left(nspname, 14) <> 'pg_toast_temp_'
  LOOP
    EXECUTE format('ALTER SCHEMA %I OWNER TO %I', r.nspname, dst);
  END LOOP;

  FOR r IN
    SELECT c.relkind, n.nspname, c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relowner = src_oid
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
      AND left(n.nspname, 8) <> 'pg_temp_'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.objid = c.oid
                        AND d.classid = 'pg_class'::regclass
                        AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER %s %I.%I OWNER TO %I',
      CASE r.relkind WHEN 'v' THEN 'VIEW'
                     WHEN 'm' THEN 'MATERIALIZED VIEW'
                     WHEN 'f' THEN 'FOREIGN TABLE'
                     ELSE 'TABLE' END,
      r.nspname, r.relname, dst);
  END LOOP;

  FOR r IN
    SELECT n.nspname, c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relowner = src_oid
      AND c.relkind = 'S'
      AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
      AND left(n.nspname, 8) <> 'pg_temp_'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.objid = c.oid
                        AND d.classid = 'pg_class'::regclass
                        AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER SEQUENCE %I.%I OWNER TO %I', r.nspname, r.relname, dst);
  END LOOP;

  FOR r IN
    SELECT t.typtype, n.nspname, t.typname
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typowner = src_oid
      AND t.typelem = 0
      AND (t.typrelid = 0
           OR EXISTS (SELECT 1 FROM pg_class c
                      WHERE c.oid = t.typrelid AND c.relkind = 'c'))
      AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
      AND left(n.nspname, 8) <> 'pg_temp_'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.objid = t.oid
                        AND d.classid = 'pg_type'::regclass
                        AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER %s %I.%I OWNER TO %I',
      CASE WHEN r.typtype = 'd' THEN 'DOMAIN' ELSE 'TYPE' END,
      r.nspname, r.typname, dst);
  END LOOP;

  FOR r IN
    SELECT p.prokind, n.nspname, p.proname,
           pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.proowner = src_oid
      AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
      AND left(n.nspname, 8) <> 'pg_temp_'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.objid = p.oid
                        AND d.classid = 'pg_proc'::regclass
                        AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER %s %I.%I(%s) OWNER TO %I',
      CASE r.prokind WHEN 'p' THEN 'PROCEDURE'
                     WHEN 'a' THEN 'AGGREGATE'
                     ELSE 'FUNCTION' END,
      r.nspname, r.proname, r.args, dst);
  END LOOP;

  FOR r IN
    SELECT oid FROM pg_largeobject_metadata WHERE lomowner = src_oid
  LOOP
    EXECUTE format('ALTER LARGE OBJECT %s OWNER TO %I', r.oid, dst);
  END LOOP;

  -- Event triggers ficam com o dono: o owner de um event trigger precisa
  -- ser superuser, transferir para n8n_app e impossivel (provado em PG 16).

  FOR r IN
    SELECT pubname FROM pg_publication WHERE pubowner = src_oid
  LOOP
    EXECUTE format('ALTER PUBLICATION %I OWNER TO %I', r.pubname, dst);
  END LOOP;

  SELECT
    (SELECT count(*) FROM pg_namespace
      WHERE nspowner = src_oid
        AND nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
        AND left(nspname, 8) <> 'pg_temp_'
        AND left(nspname, 14) <> 'pg_toast_temp_')
    + (SELECT count(*) FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relowner = src_oid
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          AND left(n.nspname, 8) <> 'pg_temp_'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                          WHERE d.objid = c.oid
                            AND d.classid = 'pg_class'::regclass
                            AND d.deptype = 'e'))
    + (SELECT count(*) FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE t.typowner = src_oid
          AND t.typelem = 0
          AND (t.typrelid = 0
               OR EXISTS (SELECT 1 FROM pg_class c
                          WHERE c.oid = t.typrelid AND c.relkind = 'c'))
          AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          AND left(n.nspname, 8) <> 'pg_temp_'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                          WHERE d.objid = t.oid
                            AND d.classid = 'pg_type'::regclass
                            AND d.deptype = 'e'))
    + (SELECT count(*) FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.proowner = src_oid
          AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          AND left(n.nspname, 8) <> 'pg_temp_'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                          WHERE d.objid = p.oid
                            AND d.classid = 'pg_proc'::regclass
                            AND d.deptype = 'e'))
    + (SELECT count(*) FROM pg_largeobject_metadata WHERE lomowner = src_oid)
    + (SELECT count(*) FROM pg_publication WHERE pubowner = src_oid)
  INTO restantes;

  IF restantes > 0 THEN
    RAISE EXCEPTION 'objetos restantes do dono apos transferencia: %', restantes;
  END IF;
END
\$\$;
SQL

echo "N8N_DB_ROLE_OK user=${N8N_USER} db=${N8N_DB} (sem acesso a crm/chatwoot_crm)"
echo "Agora recrie n8n + n8n-worker com os dois composes e valide um workflow."
