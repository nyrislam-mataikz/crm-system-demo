#!/bin/sh
# Выкладка новой версии CRM (запуск с компьютера разработчика из папки demo-crm):
#   deploy/bin/deploy.sh
# 1) код → сервер (без node_modules, .next, .env*), 2) миграции, 3) сборка, 4) перезапуск, 5) проверка /api/health,
# 6) мост WhatsApp (wa-bridge): зависимости, служба, перезапуск.
set -eu
# Сервер не задан по умолчанию: это демо-копия, выкладка только на явно указанный демо-сервер.
HOST="${DEPLOY_HOST:?Укажите DEPLOY_HOST=user@адрес демо-сервера}"
KEY="${DEPLOY_KEY:-$HOME/.ssh/demo_deploy}"
SSH="ssh -i $KEY -o IdentitiesOnly=yes $HOST"
cd "$(dirname "$0")/../.."
rsync -az --delete -e "ssh -i $KEY -o IdentitiesOnly=yes" \
  --exclude node_modules --exclude .next --exclude '.env*' --exclude 'deploy/supabase/volumes/db/data' --exclude 'wa-bridge/node_modules' --exclude 'mcp-server/node_modules' \
  --exclude tests --exclude scripts/sipuni-mock \
  ./ "$HOST:/opt/demo/app/"
$SSH 'set -e
  cp /opt/demo/app/deploy/bin/*.sh /opt/demo/bin/ 2>/dev/null || true
  sudo sh /opt/demo/bin/migrate.sh /opt/demo/app/supabase
  cd /opt/demo/app
  npm ci --no-audit --no-fund --loglevel=error
  # сборка с боевыми APP_ORIGIN (HSTS) и ключом Server Actions — из env сервера
  # (ubuntu входит в группу demo и читает /etc/demo-crm/env)
  set -a; . /etc/demo-crm/env; set +a
  # кэш Next (в т.ч. уменьшенные картинки) пишет процесс CRM (пользователь demo) — сборка от ubuntu не может его
  # удалить и падает, уже стерев старую сборку (30.11). Кэш одноразовый: убираем до сборки
  sudo rm -rf .next/standalone/.next/cache
  NODE_OPTIONS=--max-old-space-size=1536 npx next build
  cp -r .next/static .next/standalone/.next/static
  # кэш Next — единственное место, куда процесс CRM может писать
  mkdir -p .next/standalone/.next/cache && sudo chown -R demo:demo .next/standalone/.next/cache
  # секрет моста WhatsApp должен быть в env до перезапуска CRM
  sudo sh /opt/demo/bin/wa-bridge-setup.sh
  # SIP-номера звонилки из CRM: папка, право CRM писать туда, службы применения (до перезапуска CRM)
  sudo sh /opt/demo/bin/softphone-lines-setup.sh
  # отчёты руководителей через ИИ (MCP): зависимости, служба, перезапуск
  sudo sh /opt/demo/bin/mcp-setup.sh
  sudo systemctl restart demo-crm
  for i in $(seq 1 30); do curl -fs http://127.0.0.1:3000/api/health >/dev/null && break; sleep 1; done
  curl -fs http://127.0.0.1:3000/api/health && echo " — CRM работает"
  # мост WhatsApp: зависимости без dev, служба, перезапуск (сессия WhatsApp сохраняется в /var/lib/demo/wa)
  (cd /opt/demo/app/wa-bridge && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
  sudo systemctl restart demo-wa
  sleep 4
  systemctl is-active demo-wa && echo " — мост WhatsApp запущен"'
