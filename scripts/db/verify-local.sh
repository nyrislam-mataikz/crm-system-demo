#!/usr/bin/env bash
# Проверка миграций без Docker-стека Supabase: Postgres → заглушка Supabase → все миграции →
# инварианты безопасности → SQL-тесты прав (supabase/sql-tests/*.sql).
#
# Локально:  scripts/db/verify-local.sh [рабочая_папка]   — поднимет временный кластер (нужны initdb/pg_ctl/psql)
# В CI:      VERIFY_PG_URL=postgresql://postgres:pass@localhost:5432/postgres scripts/db/verify-local.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

if [[ -n "${VERIFY_PG_URL:-}" ]]; then
  ADMIN_URL="$VERIFY_PG_URL"
  psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -X -q -c "drop database if exists crm_verify" -c "create database crm_verify"
  DB_URL="${ADMIN_URL%/*}/crm_verify"
else
  WORK="${1:-$(mktemp -d)}"
  PORT="${PGPORT_VERIFY:-55432}"
  DATA="$WORK/pgdata"
  LOG="$WORK/postgres.log"
  cleanup() {
    pg_ctl -D "$DATA" -m immediate stop >/dev/null 2>&1 || true
    rm -rf "$DATA"
  }
  trap cleanup EXIT
  rm -rf "$DATA"
  initdb -D "$DATA" -U postgres --auth=trust --encoding=UTF8 --locale=C >/dev/null
  # TCP на 127.0.0.1 и без Unix-сокета (путь к папке может быть длиннее лимита в 103 байта)
  pg_ctl -D "$DATA" -o "-p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" -l "$LOG" -w start >/dev/null
  psql "postgresql://postgres@127.0.0.1:$PORT/postgres" -v ON_ERROR_STOP=1 -X -q -c "create database crm_verify"
  DB_URL="postgresql://postgres@127.0.0.1:$PORT/crm_verify"
fi

PSQL=(psql "$DB_URL" -v ON_ERROR_STOP=1 -X -q)

echo "→ заглушка Supabase"
"${PSQL[@]}" -f "$ROOT/scripts/db/supabase-stub.sql"

echo "→ миграции"
for f in "$ROOT"/supabase/migrations/*.sql; do
  echo "   $(basename "$f")"
  "${PSQL[@]}" -f "$f"
done

echo "→ инварианты безопасности"
"${PSQL[@]}" -f "$ROOT/supabase/checks/db-invariants.sql"

if compgen -G "$ROOT/supabase/sql-tests/*.sql" >/dev/null; then
  echo "→ SQL-тесты"
  for f in "$ROOT"/supabase/sql-tests/*.sql; do
    echo "   $(basename "$f")"
    "${PSQL[@]}" -f "$f"
  done
fi

if [[ -f "$ROOT/supabase/sql-tests/003_chats.sql" ]]; then
  # Настоящая параллельность: 5 соединений одновременно. Нужен канал из 003_chats.sql.
  echo "→ гонка: 5 одновременных сообщений от нового клиента"
  pids=()
  for i in 1 2 3 4 5; do
    "${PSQL[@]}" -c "set role service_role; select public.svc_ingest_chat_message(jsonb_build_object(
      'external_id', '00000000-0000-4000-8000-00000000000$i', 'channel_external_id', 'aaaaaaaa-0000-4000-8000-000000000001',
      'chat_type', 'whatsapp', 'chat_id', '77012223344', 'ts', '2026-10-21T11:00:0${i}Z', 'type', 'text',
      'body', 'сообщение $i', 'preview', 'сообщение $i', 'contact', jsonb_build_object('name', 'Гонка')))" >/dev/null &
    pids+=($!)
  done
  for p in "${pids[@]}"; do wait "$p"; done
  "${PSQL[@]}" -c "do \$\$ begin
    assert (select count(*) from public.contacts where phone_e164 = '+77012223344') = 1, 'гонка: один клиент';
    assert (select count(*) from public.deals d join public.contacts c on c.id = d.contact_id where c.phone_e164 = '+77012223344') = 1, 'гонка: одна сделка';
    assert (select count(*) from public.chat_threads where chat_id = '77012223344') = 1, 'гонка: один чат';
    assert (select count(*) from public.chat_messages m join public.chat_threads t on t.id = m.thread_id where t.chat_id = '77012223344') = 5, 'гонка: все 5 сообщений';
  end \$\$;"
fi

if [[ -f "$ROOT/supabase/sql-tests/004_calls.sql" ]]; then
  # Звонок и сообщение в WhatsApp с одного нового номера одновременно — один клиент и одна сделка
  echo "→ гонка: 3 звонка и сообщение с нового номера одновременно"
  pids=()
  for i in 1 2 3; do
    "${PSQL[@]}" -c "set role service_role; select public.svc_ingest_call_event(jsonb_build_object(
      'call_id', '1792600000.90$i', 'event', 1, 'ts', '2026-10-21T12:00:0${i}Z', 'src_type', 1, 'dst_type', 1,
      'client_phone', '+77015556677', 'dedupe_key', md5('race$i')))" >/dev/null &
    pids+=($!)
  done
  "${PSQL[@]}" -c "set role service_role; select public.svc_ingest_chat_message(jsonb_build_object(
    'external_id', '00000000-0000-4000-8000-000000000099', 'channel_external_id', 'aaaaaaaa-0000-4000-8000-000000000001',
    'chat_type', 'whatsapp', 'chat_id', '77015556677', 'ts', '2026-10-21T12:00:00Z', 'type', 'text', 'body', 'и написал', 'preview', 'и написал'))" >/dev/null &
  pids+=($!)
  for p in "${pids[@]}"; do wait "$p"; done
  "${PSQL[@]}" -c "do \$\$ begin
    assert (select count(*) from public.contacts where phone_e164 = '+77015556677') = 1, 'гонка звонков: один клиент';
    assert (select count(*) from public.deals d join public.contacts c on c.id = d.contact_id where c.phone_e164 = '+77015556677') = 1, 'гонка звонков: одна сделка';
    assert (select count(*) from public.calls where client_phone = '+77015556677') = 3, 'гонка звонков: все 3 звонка';
  end \$\$;"
fi

echo "✓ База проверена"
