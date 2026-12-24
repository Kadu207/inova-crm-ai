#!/usr/bin/env bash
# backup.sh — Postgres pg_dump + MinIO mirror notes
# Cron: 0 3 * * * gestaoti /opt/inova-crm-ai/infrastructure/scripts/backup.sh >> /opt/inova-crm-ai/logs/backup.log 2>&1
# Override: BACKUP_ROOT=/var/backups/inova-crm (requires writable dir)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
BACKUP_ROOT="${BACKUP_ROOT:-/opt/inova-crm-ai/backups}"
DATE_STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RETENTION_DAYS="${RETENTION_DAYS:-30}"

# Load env if present (strip CRLF from Windows-edited .env)
if [ -f "${ROOT_DIR}/infrastructure/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  # shellcheck disable=SC1090
  source <(sed 's/\r$//' "${ROOT_DIR}/infrastructure/.env")
  set +a
fi

POSTGRES_USER="${POSTGRES_USER:-inova}"
# App data lives in POSTGRES_APP_DB (crm); POSTGRES_DB may be the bootstrap DB (postgres).
POSTGRES_DB="${POSTGRES_APP_DB:-${POSTGRES_DB:-crm}}"
if [ "${POSTGRES_DB}" = "postgres" ]; then
  POSTGRES_DB="crm"
fi
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-inova-crm-postgres}"

mkdir -p "${BACKUP_ROOT}/postgres" "${BACKUP_ROOT}/minio"
chmod 700 "${BACKUP_ROOT}" "${BACKUP_ROOT}/postgres" "${BACKUP_ROOT}/minio" 2>/dev/null || true

# Spec 041: alerta em falha pelo bot existente (sem secret novo; sem env = no-op).
notify_failure() {
  if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_BOOKING_NOTIFY_CHAT_ID:-}" ]; then
    curl -sS -m 10 "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
      --data-urlencode "chat_id=${TELEGRAM_BOOKING_NOTIFY_CHAT_ID}" \
      --data-urlencode "text=🛡️ Backup do CRM FALHOU em $(hostname) (${DATE_STAMP}). Confira logs/backup.log." \
      >/dev/null 2>&1 || true
  fi
}
cleanup_tmp() { rm -f "${BACKUP_ROOT}/postgres/"*.tmp 2>/dev/null || true; }
trap 'cleanup_tmp; notify_failure' ERR

echo "[${DATE_STAMP}] Starting Inova CRM backup"

# --- PostgreSQL ---
PG_FILE="${BACKUP_ROOT}/postgres/inova-crm-${DATE_STAMP}.sql.gz"
PG_TMP="${PG_FILE}.tmp"
echo "==> pg_dump -> ${PG_FILE}"
# Atômico: só publica depois de dump completo + gzip íntegro.
docker exec "${POSTGRES_CONTAINER}" pg_dump -U "${POSTGRES_USER}" "${POSTGRES_DB}" | gzip > "${PG_TMP}"
gzip -t "${PG_TMP}"
mv "${PG_TMP}" "${PG_FILE}"
chmod 600 "${PG_FILE}"
# Criptografia opcional: só com chave do dono configurada (nunca inventada).
if [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
  gpg --batch --yes --trust-model always --encrypt --recipient "${BACKUP_GPG_RECIPIENT}" \
    --output "${PG_FILE}.gpg" "${PG_FILE}"
  chmod 600 "${PG_FILE}.gpg"
  rm -f "${PG_FILE}"
  PG_FILE="${PG_FILE}.gpg"
  echo "    Backup criptografado (GPG): ${PG_FILE}"
fi
( cd "${BACKUP_ROOT}/postgres" && sha256sum "$(basename "${PG_FILE}")" > "$(basename "${PG_FILE}").sha256" )
chmod 600 "${PG_FILE}.sha256"
ln -sf "$(basename "${PG_FILE}")" "${BACKUP_ROOT}/postgres/latest.sql.gz"
ln -sf "$(basename "${PG_FILE}").sha256" "${BACKUP_ROOT}/postgres/latest.sql.gz.sha256"
echo "    Postgres backup OK ($(du -h "${PG_FILE}" | cut -f1), sha256 ao lado)"

# --- MinIO ---
MINIO_ENDPOINT="${MINIO_ENDPOINT:-http://127.0.0.1:9405}"
MINIO_ALIAS="${MINIO_ALIAS:-inova}"
MINIO_BUCKET="${MINIO_BUCKET:-inova-crm}"
MINIO_DIR="${BACKUP_ROOT}/minio/${DATE_STAMP}"

if command -v mc >/dev/null 2>&1; then
  if [ -n "${MINIO_ROOT_USER:-}" ] && [ -n "${MINIO_ROOT_PASSWORD:-}" ]; then
    mc alias set "${MINIO_ALIAS}" "${MINIO_ENDPOINT}" "${MINIO_ROOT_USER}" "${MINIO_ROOT_PASSWORD}" >/dev/null
  fi
  echo "==> mc mirror ${MINIO_ALIAS}/${MINIO_BUCKET} -> ${MINIO_DIR}"
  if mc mirror --overwrite "${MINIO_ALIAS}/${MINIO_BUCKET}" "${MINIO_DIR}"; then
    ln -sfn "${DATE_STAMP}" "${BACKUP_ROOT}/minio/latest"
    echo "    MinIO mirror OK"
  else
    echo "    WARN: MinIO mirror failed — Postgres backup kept; run infrastructure/scripts/setup-minio-mc.sh"
  fi
else
  echo "==> mc not installed — MinIO backup skipped"
  echo "    Run: bash infrastructure/scripts/setup-minio-mc.sh"
fi

# --- Retention ---
echo "==> Pruning backups older than ${RETENTION_DAYS} days"
# Retenção nunca apaga o alvo de latest (nem o checksum dele).
LATEST_TARGET="$(readlink "${BACKUP_ROOT}/postgres/latest.sql.gz" 2>/dev/null || true)"
find "${BACKUP_ROOT}/postgres" -name 'inova-crm-*.sql.gz*' -mtime +"${RETENTION_DAYS}" \
  ! -name "${LATEST_TARGET}" ! -name "${LATEST_TARGET}.sha256" -delete 2>/dev/null || true
find "${BACKUP_ROOT}/minio" -maxdepth 1 -type d -mtime +"${RETENTION_DAYS}" ! -name minio -exec rm -rf {} + 2>/dev/null || true

echo "[${DATE_STAMP}] Backup complete"
