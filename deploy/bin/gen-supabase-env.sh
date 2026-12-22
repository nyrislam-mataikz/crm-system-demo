#!/bin/sh
# Создаёт .env с секретами Supabase (один раз, на сервере). Секреты на экран не выводятся.
# Ключи ANON/SERVICE_ROLE — JWT HS256 на 5 лет, как в официальном supabase/docker/utils/generate-keys.sh.
set -eu
OUT="${1:-.env}"
[ -e "$OUT" ] && { echo "$OUT уже есть — не перезаписываю"; exit 1; }
umask 077
b64url() { openssl enc -base64 -A | tr '+/' '-_' | tr -d '='; }
jwt_secret=$(openssl rand -hex 32)
iat=$(date +%s); exp=$((iat + 5 * 365 * 86400))
header=$(printf '%s' '{"alg":"HS256","typ":"JWT"}' | b64url)
token() {
  body=$(printf '%s' "{\"role\":\"$1\",\"iss\":\"supabase\",\"iat\":$iat,\"exp\":$exp}" | b64url)
  sig=$(printf '%s' "$header.$body" | openssl dgst -binary -sha256 -hmac "$jwt_secret" | b64url)
  printf '%s.%s.%s' "$header" "$body" "$sig"
}
cat > "$OUT" <<ENV
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$jwt_secret
ANON_KEY=$(token anon)
SERVICE_ROLE_KEY=$(token service_role)
SITE_URL=https://demo-crm.example
API_EXTERNAL_URL=https://demo-crm.example
STORAGE_PUBLIC_URL=https://files.demo-crm.example/storage/v1
ENV
echo "создан $OUT"
