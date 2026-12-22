#!/bin/sh
# Мост WhatsApp (wa-bridge): папка состояния, секрет, служба systemd. Запуск на сервере от root, повторный запуск безопасен:
#   sudo sh /opt/demo/bin/wa-bridge-setup.sh
# Зависимости моста ставит deploy.sh (npm ci в /opt/demo/app/wa-bridge).
set -eu
APP=/opt/demo/app
STATE=/var/lib/demo/wa
ENV=/etc/demo-crm/env

# ключи сессии WhatsApp и очередь — только владелец службы
install -d -o demo -g demo -m 700 "$STATE"

# общий секрет CRM ⇄ мост — один раз
if ! grep -q '^WA_BRIDGE_SECRET=' "$ENV"; then
  echo "WA_BRIDGE_SECRET=$(openssl rand -hex 32)" >> "$ENV"
fi

install -m 644 "$APP/deploy/systemd/demo-wa.service" /etc/systemd/system/demo-wa.service
systemctl daemon-reload
systemctl enable demo-wa >/dev/null 2>&1 || true
