#!/usr/bin/env bash
# One-command CartBatch install for a fresh Ubuntu 22.04/24.04 server (Oracle Cloud Always Free, Google Cloud e2-micro, any VPS).
# Run it again at any time to update to the latest code.
#
#   curl -fsSL https://raw.githubusercontent.com/ishanshaji/cartbatch/main/deploy/install.sh | sudo bash
#
# Optional settings (pass with sudo env NAME=value bash ...):
#   DOMAIN      Public hostname. Default: <server-ip>.sslip.io (a free hostname that points at this server).
#   REPO_URL    Git URL to clone. For a private repository use https://<token>@github.com/owner/repo.
#   BRANCH      Branch to deploy. Default: main.
#   SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, CARTBATCH_CAMPUSES   Asked for on first install if not set.
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/ishanshaji/cartbatch.git}"
BRANCH="${BRANCH:-main}"
APP=/opt/cartbatch
ENV_FILE="$APP/.env"

[[ $EUID -eq 0 ]] || { echo "Run this as root (with sudo)." >&2; exit 1; }
command -v apt-get >/dev/null || { echo "This installer supports Ubuntu/Debian only." >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive

echo "==> Installing system packages"
apt-get update -q
apt-get install -yq ca-certificates curl git gnupg debian-keyring debian-archive-keyring apt-transport-https

if ! node -v 2>/dev/null | grep -q '^v2[4-9]'; then
  echo "==> Installing Node.js 24"
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -yq nodejs
fi

if ! command -v caddy >/dev/null; then
  echo "==> Installing Caddy (HTTPS reverse proxy)"
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -yq caddy
fi

id cartbatch >/dev/null 2>&1 || useradd --system --home-dir /var/lib/cartbatch --shell /usr/sbin/nologin cartbatch

echo "==> Fetching CartBatch ($BRANCH)"
if [[ -d "$APP/.git" ]]; then
  git -C "$APP" fetch --depth 1 origin "$BRANCH"
  git -C "$APP" checkout -q -B "$BRANCH" FETCH_HEAD
else
  git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$APP"
fi
chown -R root:root "$APP"

if [[ ! -f "$ENV_FILE" ]]; then
  if [[ -z "${DOMAIN:-}" ]]; then
    IP="$(curl -fsS4 https://ifconfig.me || curl -fsS4 https://api.ipify.org)"
    DOMAIN="${IP//./-}.sslip.io"
  fi
  ask() { local name=$1 prompt=$2; if [[ -z "${!name:-}" ]]; then read -rp "$prompt: " "$name" </dev/tty; fi; }
  ask SUPABASE_URL "Supabase Project URL (https://xxxx.supabase.co)"
  ask SUPABASE_PUBLISHABLE_KEY "Supabase publishable key (sb_publishable_...)"
  ask CARTBATCH_CAMPUSES 'Campuses as JSON, e.g. {"manit.ac.in":"MANIT"}'
  umask 077
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
CARTBATCH_ORIGIN=https://$DOMAIN
CARTBATCH_HOST=127.0.0.1
PORT=4173
CARTBATCH_TRUST_PROXY=1
CARTBATCH_CAMPUSES=$CARTBATCH_CAMPUSES
SUPABASE_URL=$SUPABASE_URL
SUPABASE_PUBLISHABLE_KEY=$SUPABASE_PUBLISHABLE_KEY
EOF
  echo "==> Wrote $ENV_FILE (edit it and run: sudo systemctl restart cartbatch)"
fi
DOMAIN="$(sed -n 's|^CARTBATCH_ORIGIN=https://||p' "$ENV_FILE")"

echo "==> Configuring Caddy for https://$DOMAIN"
sed "s/^cartbatch\.example\.edu {/$DOMAIN {/" "$APP/deploy/Caddyfile" > /etc/caddy/Caddyfile
systemctl enable -q caddy
systemctl reload caddy || systemctl restart caddy

echo "==> Opening ports 80 and 443 in the server firewall"
if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then
  ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
fi
# Oracle Cloud Ubuntu images ship iptables rules that reject everything except SSH.
for port in 80 443; do
  iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport "$port" -j ACCEPT
done
command -v netfilter-persistent >/dev/null && netfilter-persistent save >/dev/null 2>&1 || true

echo "==> Starting CartBatch"
cp "$APP"/deploy/cartbatch.service "$APP"/deploy/cartbatch-backup.service "$APP"/deploy/cartbatch-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable -q cartbatch cartbatch-backup.timer
systemctl restart cartbatch
systemctl start cartbatch-backup.timer

for _ in $(seq 20); do
  if curl -fsS http://127.0.0.1:4173/healthz >/dev/null 2>&1; then
    echo
    echo "CartBatch is running at https://$DOMAIN"
    echo "Logs: sudo journalctl -u cartbatch -f    Update: rerun this installer"
    exit 0
  fi
  sleep 1
done
echo "CartBatch didn't become healthy. Recent logs:" >&2
journalctl -u cartbatch -n 30 --no-pager >&2
exit 1
