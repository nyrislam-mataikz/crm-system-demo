#!/bin/sh
# Применяет новые миграции к боевой базе (на сервере). Учёт — в supabase_migrations.schema_migrations
# (тот же формат, что у Supabase CLI), повторный запуск безопасен. Каждая миграция — в своей транзакции.
# Затем — проверка инвариантов безопасности (supabase/checks/db-invariants.sql).
set -eu
DIR="${1:-/opt/demo/app/supabase}"
PSQL="docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -X -q"

$PSQL <<'SQL'
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
SQL

applied=0
for f in "$DIR"/migrations/*.sql; do
  base=$(basename "$f" .sql)
  version=${base%%_*}
  name=${base#*_}
  exists=$($PSQL -t -A -c "select 1 from supabase_migrations.schema_migrations where version = '$version'")
  [ "$exists" = "1" ] && continue
  echo "→ $base"
  { echo "begin;"; cat "$f"; echo; echo "insert into supabase_migrations.schema_migrations (version, name) values ('$version', '$name');"; echo "commit;"; } | $PSQL
  applied=$((applied + 1))
done
echo "применено миграций: $applied"
$PSQL < "$DIR/checks/db-invariants.sql"
