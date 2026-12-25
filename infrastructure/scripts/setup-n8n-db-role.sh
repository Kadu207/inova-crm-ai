#!/usr/bin/env bash
# setup-n8n-db-role.sh — usuario proprio do n8n no Postgres (spec 052).
#
# Cria/rotaciona N8N_DB_USER (padrao n8n_app, NOSUPERUSER/NOBYPASSRLS),
# transfere a posse do banco n8n_crm e dos objetos que o dono tem NELE
# (REASSIGN OWNED roda dentro de n8n_crm: nao toca crm/chatwoot_crm).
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

# Objetos existentes do n8n (tabelas/sequences do dono dentro de n8n_crm).
docker exec -i inova-crm-postgres psql -U "$PGUSER" -d "$N8N_DB" -v ON_ERROR_STOP=1 <<SQL
REASSIGN OWNED BY "${PGUSER}" TO "${N8N_USER}";
SQL

echo "N8N_DB_ROLE_OK user=${N8N_USER} db=${N8N_DB} (sem acesso a crm/chatwoot_crm)"
echo "Agora recrie n8n + n8n-worker com os dois composes e valide um workflow."
