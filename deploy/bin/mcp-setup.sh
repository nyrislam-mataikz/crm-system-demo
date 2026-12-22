#!/bin/sh
# Отчёты руководителей через ИИ (MCP): служба demo-mcp на 127.0.0.1:3500, nginx пускает на https://<CRM>/mcp.
# Запуск от root после миграции 20261124000100_mcp_reports: sudo sh /opt/demo/bin/mcp-setup.sh
# Пароль роли mcp_reader создаётся один раз и хранится только в /etc/demo-crm/mcp.env (root:demo-mcp 640).
set -eu
APP=/opt/demo/app
ENV=/etc/demo-crm/mcp.env
PSQL="docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -X -q"

getent group demo-mcp >/dev/null || groupadd --system demo-mcp
id demo-mcp >/dev/null 2>&1 || useradd --system --gid demo-mcp --home-dir /nonexistent --no-create-home --shell /usr/sbin/nologin demo-mcp

if [ ! -s "$ENV" ]; then
  # строгие права — только на файл с паролем (подоболочка: дальше npm ставит пакеты с обычными правами)
  (
    umask 077
    pw=$(openssl rand -hex 24)
    printf 'MCP_PORT=3500\nMCP_DATABASE_URL=postgres://mcp_reader:%s@127.0.0.1:5432/postgres\n' "$pw" > "$ENV"
    # пароль — через stdin psql, не в командной строке
    printf "alter role mcp_reader login password '%s';\n" "$pw" | $PSQL
  )
  echo "mcp: роль mcp_reader получила пароль"
fi
chown root:demo-mcp "$ENV"
chmod 640 "$ENV"

(cd "$APP/mcp-server" && umask 022 && npm ci --omit=dev --no-audit --no-fund --loglevel=error --no-update-notifier)
install -m 644 "$APP/deploy/systemd/demo-mcp.service" /etc/systemd/system/demo-mcp.service
systemctl daemon-reload
systemctl enable demo-mcp >/dev/null 2>&1
systemctl restart demo-mcp
sleep 2
curl -fs http://127.0.0.1:3500/health >/dev/null && echo "mcp: служба работает"
