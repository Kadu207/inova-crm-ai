#!/usr/bin/env bash
# restore-smoke.sh — non-destructive restore into crm_restore_smoke, validate, drop.
# Does NOT touch the production database (crm).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
BACKUP_ROOT="${BACKUP_ROOT:-/opt/inova-crm-ai/backups}"
SMOKE_DB="${SMOKE_DB:-crm_restore_smoke}"

if [ -f "${ROOT_DIR}/infrastructure/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  # shellcheck disable=SC1090
  source <(sed 's/\r$//' "${ROOT_DIR}/infrastructure/.env")
  set +a
fi

POSTGRES_USER="${POSTGRES_USER:-inova}"
POSTGRES_DB="${POSTGRES_APP_DB:-${POSTGRES_DB:-crm}}"
if [ "${POSTGRES_DB}" = "postgres" ]; then
  POSTGRES_DB="crm"
fi
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-inova-crm-postgres}"
PG_FILE="${1:-${BACKUP_ROOT}/postgres/latest.sql.gz}"

if [ ! -f "${PG_FILE}" ]; then
  echo "ERROR: backup file not found: ${PG_FILE}" >&2
  exit 1
fi

if [ "${SMOKE_DB}" = "${POSTGRES_DB}" ] || [ "${SMOKE_DB}" = "crm" ] || [ "${SMOKE_DB}" = "postgres" ]; then
  echo "ERROR: SMOKE_DB must not be a production/system database" >&2
  exit 1
fi

# Spec 041: checksum obrigatório quando presente ao lado do arquivo.
if [ -f "${PG_FILE}.sha256" ]; then
  ( cd "$(dirname "${PG_FILE}")" && sha256sum -c "$(basename "${PG_FILE}").sha256" )
  echo "    OK sha256"
fi
gzip -t "${PG_FILE}"
echo "==> restore-smoke from ${PG_FILE} into ${SMOKE_DB}"

docker exec "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d postgres -v ON_ERROR_STOP=1 \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${SMOKE_DB}' AND pid <> pg_backend_pid();" \
  >/dev/null 2>&1 || true

docker exec "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS ${SMOKE_DB};"

docker exec "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d postgres -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE ${SMOKE_DB};"

gunzip -c "${PG_FILE}" | docker exec -i "${POSTGRES_CONTAINER}" \
  psql -U "${POSTGRES_USER}" -d "${SMOKE_DB}" -v ON_ERROR_STOP=1 >/dev/null

for table in tenants users opportunities audit_logs refresh_tokens; do
  count=$(docker exec "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d "${SMOKE_DB}" -tAc \
    "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '${table}';")
  if [ "${count}" != "1" ]; then
    echo "ERROR: expected table ${table} after restore" >&2
    docker exec "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${SMOKE_DB};" || true
    exit 1
  fi
  echo "    OK table ${table}"
done

rls_count=$(docker exec "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d "${SMOKE_DB}" -tAc \
  "SELECT COUNT(*) FROM pg_class WHERE relrowsecurity AND relforcerowsecurity;")
echo "    tabelas com RLS forçada no restore: ${rls_count}"
if [ "${rls_count}" = "0" ]; then
  echo "ERROR: nenhuma tabela com RLS forçada após restore" >&2
  docker exec "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${SMOKE_DB};" || true
  exit 1
fi

docker exec "${POSTGRES_CONTAINER}" psql -U "${POSTGRES_USER}" -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS ${SMOKE_DB};"

echo "RESTORE_SMOKE_OK"
