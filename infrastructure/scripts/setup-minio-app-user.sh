#!/usr/bin/env bash
# setup-minio-app-user.sh — usuario proprio da API no MinIO (spec 052).
#
# Cria MINIO_APP_USER com policy apenas no bucket do CRM (sem admin, sem
# outros buckets) e anexa a policy. A API passa a usar MINIO_APP_* pelo
# compose; root fica so para administracao/backup.
#
# Pre-requisitos: mc instalado e alias configurado (setup-minio-mc.sh) e
# infrastructure/.env com MINIO_APP_USER + MINIO_APP_PASSWORD (distinta da
# MINIO_ROOT_PASSWORD). Depois: recriar so a api e testar upload/download.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
ENV_FILE="${ENV_FILE:-infrastructure/.env}"
get_env() { grep "^$1=" "$ENV_FILE" | cut -d= -f2- | tr -d '\r' || true; }
ALIAS="${MINIO_ALIAS:-inova}"
BUCKET="$(get_env MINIO_BUCKET)"; BUCKET="${BUCKET:-inova-crm}"
APP_USER="$(get_env MINIO_APP_USER)"
APP_PASS="$(get_env MINIO_APP_PASSWORD)"
ROOT_USER="$(get_env MINIO_ROOT_USER)"
ROOT_PASS="$(get_env MINIO_ROOT_PASSWORD)"

if [[ -z "$APP_USER" || -z "$APP_PASS" ]]; then
  echo "Defina MINIO_APP_USER e MINIO_APP_PASSWORD em ${ENV_FILE} antes (spec 052)." >&2; exit 1
fi
if [[ "$APP_USER" == "$ROOT_USER" || "$APP_PASS" == "$ROOT_PASS" ]]; then
  echo "Usuario/senha do app precisam ser distintos do root do MinIO." >&2; exit 1
fi
if ! command -v mc >/dev/null 2>&1; then
  echo "mc nao encontrado. Rode setup-minio-mc.sh (nota: dl.min.io pode nao" >&2
  echo "servir mais o binario comunitario — ver docs/infra-hardening-052.md)." >&2
  exit 1
fi

POLICY_FILE="$(mktemp)"
trap 'rm -f "$POLICY_FILE"' EXIT
cat >"$POLICY_FILE" <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetBucketLocation", "s3:ListBucket"],
      "Resource": ["arn:aws:s3:::${BUCKET}"]
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": ["arn:aws:s3:::${BUCKET}/*"]
    }
  ]
}
JSON

mc admin policy create "$ALIAS" crm-app-bucket "$POLICY_FILE" >/dev/null 2>&1 \
  || mc admin policy add "$ALIAS" crm-app-bucket "$POLICY_FILE"
if ! mc admin user add "$ALIAS" "$APP_USER" "$APP_PASS" >/dev/null 2>&1; then
  # Ja existe: confirma e avisa que a senha NAO foi rotacionada por este script.
  mc admin user info "$ALIAS" "$APP_USER" >/dev/null
  echo "Usuario ja existia; senha nao alterada (rotacao: remover e recriar)." >&2
fi
mc admin policy attach "$ALIAS" crm-app-bucket --user "$APP_USER"

echo "MINIO_APP_USER_OK user=${APP_USER} bucket=${BUCKET} policy=crm-app-bucket"
echo "Agora recrie so a api (dois composes, --profile apps, --no-deps) e teste foto/anexo."
