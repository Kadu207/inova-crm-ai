#!/usr/bin/env bash
# Specs 046/047 — slatec.inovatitech.com.br pelo túnel Cloudflare do CRM,
# na porta dedicada 64010 (a 9400 continua sendo a do CRM).
#
# O slatec NÃO pode ser registro A para o IP da VPS: o frontend do CRM
# escuta só em localhost (9400 CRM / 64010 slatec, túnel), e o A cai no
# servidor padrão da
# origem, que serve outro projeto (app de agenda). Este script:
#   1. prova localmente que o frontend responde o app do técnico para o
#      Host do slatec (middleware spec 044);
#   2. adiciona/migra o ingress slatec -> 127.0.0.1:64010 no config local do
#      cloudflared (backup + validação + restart só do cloudflared);
#   3. troca o DNS para CNAME do túnel (route dns --overwrite-dns);
#   4. prova pública: slatec = técnico, CRM 200, app (agenda) intacto.
# app.inovatitech.com.br é outro projeto e não é tocado (só leitura).
set -uo pipefail

HOST_SLATEC="slatec.inovatitech.com.br"
HOST_CRM="crm.inovatitech.com.br"
HOST_APP="app.inovatitech.com.br"
FRONTEND_LOCAL="${FRONTEND_LOCAL:-http://127.0.0.1:64010}"
CONFIG="${CLOUDFLARED_CONFIG:-}"
SLATEC_PUBLIC="${SLATEC_PUBLIC:-https://$HOST_SLATEC}"
CRM_PUBLIC="${CRM_PUBLIC:-https://$HOST_CRM}"
APP_PUBLIC="${APP_PUBLIC:-https://$HOST_APP}"

falhar() { echo "$1"; exit 1; }

# Executa com privilégio só se precisar e se sudo sem senha existir.
priv() {
  if [ "$(id -u)" -eq 0 ] || [ -w "${CONFIG:-/dev/null}" ]; then
    "$@"
  elif sudo -n true 2>/dev/null; then
    sudo -n "$@"
  else
    return 97
  fi
}

# 1) Frontend local já responde o técnico para o Host do slatec?
corpo_local=$(curl -sS -H "Host: $HOST_SLATEC" "$FRONTEND_LOCAL/" 2>/dev/null) \
  || falhar "FRONTEND_LOCAL_SEM_RESPOSTA"
echo "$corpo_local" | grep -qi "Inova Agenda AI" && falhar "FRONTEND_LOCAL_E_AGENDA"
echo "$corpo_local" | grep -qiE "App do técnico|Inova CRM" \
  || falhar "FRONTEND_LOCAL_SEM_TECNICO"
echo "frontend local OK (Host $HOST_SLATEC -> app do técnico)"

# 2) Config local do cloudflared (túnel gerenciado localmente)?
if [ -z "$CONFIG" ]; then
  for candidato in /etc/cloudflared/config.yml \
                   "$HOME/.cloudflared/config.yml" \
                   /root/.cloudflared/config.yml; do
    if [ -f "$candidato" ]; then CONFIG="$candidato"; break; fi
  done
fi
[ -n "$CONFIG" ] && [ -f "$CONFIG" ] || falhar "TUNEL_SEM_CONFIG_LOCAL_PAINEL"
grep -q "hostname: $HOST_CRM" "$CONFIG" || falhar "CONFIG_SEM_HOSTNAME_CRM"
command -v cloudflared >/dev/null || falhar "CLOUDFLARED_NAO_ENCONTRADO"
TUNNEL_ID=$(awk -F': *' '/^tunnel:/{print $2; exit}' "$CONFIG" | tr -d '"'"'"' ')
[ -n "$TUNNEL_ID" ] || falhar "CONFIG_SEM_TUNNEL_ID"
echo "config: $CONFIG (túnel $TUNNEL_ID)"

BACKUP="$CONFIG.bak-slatec-$(date +%Y%m%d%H%M%S)"
priv cp -a "$CONFIG" "$BACKUP" || falhar "BACKUP_CONFIG_FALHOU_SEM_PERMISSAO"
echo "backup: $BACKUP"

rollback_config() {
  echo "ROLLBACK_CONFIG"
  priv cp -a "$BACKUP" "$CONFIG" && restart_cloudflared \
    && echo "ROLLBACK_OK" || echo "ROLLBACK_FALHOU"
  exit 1
}

restart_cloudflared() {
  if systemctl restart cloudflared 2>/dev/null; then return 0; fi
  if sudo -n systemctl restart cloudflared 2>/dev/null; then return 0; fi
  return 1
}

# 3) Ingress do slatec antes do catch-all (idempotente).
TMP_CONFIG=$(mktemp)
trap 'rm -f "$TMP_CONFIG"' EXIT
python3 - "$CONFIG" "$HOST_SLATEC" "$TMP_CONFIG" <<'PY' || falhar "INGRESS_SLATEC_DIVERGENTE_NAO_ALTERADO"
import sys
path, host, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
lines = open(path).read().splitlines()
for i, line in enumerate(lines):
    if line.strip() == f"- hostname: {host}":
        service = lines[i + 1].strip() if i + 1 < len(lines) else ""
        if service == "service: http://127.0.0.1:64010":
            sys.exit(0)
        if service == "service: http://127.0.0.1:9400":
            indent = lines[i + 1][: len(lines[i + 1]) - len(lines[i + 1].lstrip())]
            lines[i + 1] = indent + "service: http://127.0.0.1:64010"
            open(out_path, "w").write("\n".join(lines) + "\n")
            sys.exit(0)
        sys.exit(3)
bloco = [f"  - hostname: {host}", "    service: http://127.0.0.1:64010", ""]
for i, line in enumerate(lines):
    if "service: http_status:404" in line:
        inicio = i - 1 if i > 0 and lines[i - 1].strip() == "- service: http_status:404" else i
        # catch-all pode vir como "- service: http_status:404" numa linha só
        lines[inicio:inicio] = bloco
        open(out_path, "w").write("\n".join(lines) + "\n")
        sys.exit(0)
sys.exit(4)
PY
if [ -s "$TMP_CONFIG" ]; then
  priv cp "$TMP_CONFIG" "$CONFIG" || rollback_config
fi
grep -q "hostname: $HOST_SLATEC" "$CONFIG" || rollback_config
cloudflared tunnel --config "$CONFIG" ingress validate >/dev/null 2>&1 \
  || priv cloudflared tunnel --config "$CONFIG" ingress validate >/dev/null 2>&1 \
  || rollback_config
echo "ingress validado"

restart_cloudflared || rollback_config
sleep 3
codigo_crm=$(curl -sS -o /dev/null -w '%{http_code}' "$CRM_PUBLIC/login" 2>/dev/null || echo 000)
[ "$codigo_crm" = "200" ] || rollback_config
echo "cloudflared reiniciado, CRM público 200"

# 4) DNS: CNAME do túnel substituindo o registro A do slatec.
if cloudflared tunnel route dns --overwrite-dns "$TUNNEL_ID" "$HOST_SLATEC" >/dev/null 2>&1 \
   || sudo -n cloudflared tunnel route dns --overwrite-dns "$TUNNEL_ID" "$HOST_SLATEC" >/dev/null 2>&1; then
  echo "DNS do slatec -> túnel (CNAME)"
else
  echo "DNS_FALHOU_PAINEL"
  echo "Ingress pronto. No painel Cloudflare: apague o registro A do slatec"
  echo "e adicione Public Hostname slatec -> http://127.0.0.1:64010 no túnel do CRM."
  exit 1
fi

# 5) Prova pública (com espera de propagação).
for tentativa in $(seq 1 24); do
  corpo=$(curl -sS "$SLATEC_PUBLIC/" 2>/dev/null || true)
  if echo "$corpo" | grep -qiE "App do técnico|Inova CRM" \
     && ! echo "$corpo" | grep -qi "Inova Agenda AI"; then
    break
  fi
  [ "$tentativa" -eq 24 ] && falhar "AGUARDANDO_PROPAGACAO_DNS"
  sleep 5
done
manifest=$(curl -sS "$SLATEC_PUBLIC/app-tecnico/manifest.webmanifest" 2>/dev/null || true)
echo "$manifest" | grep -q '"start_url": "/"' || echo "aviso: manifest sem start_url / (conferir)"
codigo_crm=$(curl -sS -o /dev/null -w '%{http_code}' "$CRM_PUBLIC/login" 2>/dev/null || echo 000)
[ "$codigo_crm" = "200" ] || falhar "CRM_PUBLICO_NAO_200"
corpo_app=$(curl -sS "$APP_PUBLIC/" 2>/dev/null || true)
echo "$corpo_app" | grep -qi "Inova Agenda AI" \
  && echo "app (agenda, outro projeto) intacto" \
  || echo "aviso: app não respondeu a agenda (não foi tocado por este script)"
echo "SLATEC_TUNNEL_OK"
