#!/bin/sh
# Ключи руководителей для отчётов через ИИ (MCP). Ключ показывается один раз; в базе — только его sha256.
#   sudo sh /opt/demo/bin/mcp-token.sh create <почта руководителя> "<подпись>" [дней]   — выдать (по умолчанию 180 дней)
#   sudo sh /opt/demo/bin/mcp-token.sh list                                              — список (без ключей)
#   sudo sh /opt/demo/bin/mcp-token.sh revoke <id>                                       — отозвать
set -eu
PSQL="docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -X -q -t -A"
cmd=${1:-}
case "$cmd" in
  create)
    email=${2:-}; label=${3:-}; days=${4:-180}
    echo "$email" | grep -Eq '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' || { echo "укажите почту руководителя" >&2; exit 1; }
    [ -n "$label" ] && [ "${#label}" -le 160 ] || { echo "укажите подпись (коротко: кто и для чего)" >&2; exit 1; }
    echo "$days" | grep -Eq '^[0-9]{1,4}$' || { echo "срок — число дней" >&2; exit 1; }
    token=$(openssl rand -base64 36 | tr '+/' '-_' | tr -d '=\n')
    hash=$(printf %s "$token" | sha256sum | cut -d' ' -f1)
    id=$(printf "%s\n" \
      "insert into app.mcp_tokens (profile_id, label, token_hash, expires_at)" \
      "select p.id, :'label', :'hash', now() + make_interval(days => :days) from public.profiles p" \
      "where lower(p.email) = lower(:'email') and p.role = 'admin' and p.active returning id;" \
      | $PSQL -v email="$email" -v label="$label" -v hash="$hash" -v days="$days")
    [ -n "$id" ] || { echo "нет действующего руководителя с такой почтой" >&2; exit 1; }
    echo "Ключ выдан (id $id). Показывается один раз — передайте руководителю лично:"
    echo "$token"
    ;;
  list)
    echo "select t.id || ' | ' || p.full_name || ' | ' || t.label || ' | создан ' || to_char(t.created_at at time zone 'Asia/Almaty', 'DD.MM.YYYY')
      || ' | до ' || coalesce(to_char(t.expires_at at time zone 'Asia/Almaty', 'DD.MM.YYYY'), '—')
      || ' | ' || case when t.revoked_at is not null then 'отозван' else 'действует' end
      || ' | последний раз ' || coalesce(to_char(t.last_used_at at time zone 'Asia/Almaty', 'DD.MM HH24:MI'), '—')
      from app.mcp_tokens t join public.profiles p on p.id = t.profile_id order by t.created_at;" | $PSQL
    ;;
  revoke)
    tid=${2:-}
    echo "$tid" | grep -Eq '^[0-9a-f-]{36}$' || { echo "укажите id ключа (из list)" >&2; exit 1; }
    printf "%s\n" "update app.mcp_tokens set revoked_at = now() where id = :'tid' and revoked_at is null returning 'отозван';" | $PSQL -v tid="$tid"
    ;;
  *) echo "использование: mcp-token.sh create <почта> \"<подпись>\" [дней] | list | revoke <id>" >&2; exit 1 ;;
esac
