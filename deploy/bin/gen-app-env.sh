#!/bin/sh
# Создаёт /etc/demo-crm/env (root:demo, 640) — настройки CRM на сервере. Один раз; на экран ничего не выводит.
# Ключи Sipuni читаются из stdin строками KEY=value (SIPUNI_USER, SIPUNI_SECRET).
# Wazzup отключён 06.11.2026 (WhatsApp — напрямую через мост wa-bridge): его ключи больше не нужны.
set -eu
OUT=/etc/demo-crm/env
[ -e "$OUT" ] && { echo "$OUT уже есть — не перезаписываю"; exit 1; }
SB=/opt/demo/supabase/.env
anon=$(sed -n 's/^ANON_KEY=//p' "$SB")
service=$(sed -n 's/^SERVICE_ROLE_KEY=//p' "$SB")
umask 027
tmp=$(mktemp)
{
  echo "NODE_ENV=production"
  echo "HOSTNAME=127.0.0.1"
  echo "PORT=3000"
  echo "SUPABASE_URL=http://127.0.0.1:8000"
  echo "SUPABASE_PUBLIC_URL=https://files.demo-crm.example"
  echo "SUPABASE_PUBLISHABLE_KEY=$anon"
  echo "SUPABASE_SECRET_KEY=$service"
  echo "APP_ORIGIN=https://demo-crm.example"
  echo "TRUSTED_IP_HEADER=x-real-ip"
  echo "RATE_LIMIT_HMAC_KEY=$(openssl rand -hex 32)"
  echo "CRON_SECRET=$(openssl rand -hex 32)"
  echo "SIPUNI_WEBHOOK_TOKEN=$(openssl rand -hex 32)"
  echo "SOFTPHONE_SECRET=$(openssl rand -hex 32)"
  echo "SITE_WEBHOOK_TOKEN=$(openssl rand -hex 32)"
  echo "NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=$(openssl rand -base64 32)"
  # первые дни — CSP в режиме отчёта, затем убрать строку
  echo "CSP_REPORT_ONLY=1"
  grep -E '^(SIPUNI_USER|SIPUNI_SECRET)=' || true
} > "$tmp"
install -o root -g demo -m 640 "$tmp" "$OUT"
rm -f "$tmp"
echo "создан $OUT: $(cut -d= -f1 "$OUT" | tr '\n' ' ')"
