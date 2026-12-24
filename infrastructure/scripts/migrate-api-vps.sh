#!/usr/bin/env bash
# migrate-api-vps.sh — prisma migrate deploy como DONO do banco (após load-ci-images).
#
# A API roda como crm_app (NOSUPERUSER/NOBYPASSRLS, sem CREATE no schema
# public, por desenho do RLS). Migration com essa role falha (ex.: P3018 /
# permission denied for schema public) e pode deixar migration failed (P3009).
# Por isso o migrate deploy usa OWNER_URL montada de POSTGRES_USER /
# POSTGRES_PASSWORD / POSTGRES_APP_DB do infrastructure/.env (sem imprimir a
# senha) e, ao final, setup-crm-app-role.sh re-concede DML ao crm_app nas
# tabelas/sequências novas.
#
# Sem `migrate resolve` aqui: migration failed exige diagnóstico manual.
#
# Uso na VPS:
#   bash infrastructure/scripts/migrate-api-vps.sh
set -euo pipefail
cd /opt/inova-crm-ai

ENV_FILE="${ENV_FILE:-infrastructure/.env}"
PGUSER=$(grep ^POSTGRES_USER= "$ENV_FILE" | cut -d= -f2- | tr -d '\r')
PGPASS=$(grep ^POSTGRES_PASSWORD= "$ENV_FILE" | cut -d= -f2- | tr -d '\r')
APP_DB=$(grep ^POSTGRES_APP_DB= "$ENV_FILE" | cut -d= -f2- | tr -d '\r')
APP_DB="${APP_DB:-crm}"
if [[ -z "$PGUSER" || -z "$PGPASS" ]]; then
  echo "POSTGRES_USER/POSTGRES_PASSWORD ausentes em ${ENV_FILE} — abortando migrate." >&2
  exit 1
fi
OWNER_URL="postgresql://${PGUSER}:${PGPASS}@postgres:5432/${APP_DB}?schema=public"

COMPOSE=(docker compose --env-file infrastructure/.env -f infrastructure/docker-compose.yml -f infrastructure/docker-compose.vps.yml --profile apps)

echo "==> prisma migrate deploy (dono: ${PGUSER}, db: ${APP_DB})"
"${COMPOSE[@]}" exec -T -e DATABASE_URL="$OWNER_URL" api ./node_modules/.bin/prisma migrate deploy

echo "==> migrate status"
"${COMPOSE[@]}" exec -T -e DATABASE_URL="$OWNER_URL" api ./node_modules/.bin/prisma migrate status || true

echo "==> re-conceder DML ao crm_app (tabelas/sequencias novas)"
bash infrastructure/scripts/setup-crm-app-role.sh

echo "MIGRATE_API_OK"
