#!/bin/sh
# SIP-номера звонилки из CRM (Управление → Телефония): папка для файла номеров, перенос старого /etc/demo-crm/sip.json,
# службы применения (demo-softphone.path/.timer/.service), право CRM писать в эту папку.
# Запускает deploy.sh при каждой выкладке (от root) до перезапуска CRM; повторный запуск безопасен.
# Без Asterisk на сервере (звонилка не установлена, см. softphone-setup.sh) ничего не делает.
set -eu
APP=/opt/demo/app
DIR=/var/lib/demo/softphone
ENV=/etc/demo-crm/env

command -v asterisk >/dev/null 2>&1 || exit 0

# файл номеров пишет только процесс CRM (demo); root читает его службой применения
install -d -o demo -g demo -m 700 "$DIR"
node "$APP/deploy/asterisk/lines.mjs" migrate /etc/demo-crm/sip.json "$DIR/accounts.json"
grep -q '^SOFTPHONE_ACCOUNTS_FILE=' "$ENV" || echo "SOFTPHONE_ACCOUNTS_FILE=$DIR/accounts.json" >> "$ENV"

# CRM работает с ProtectSystem=strict: писать можно только в разрешённые папки
install -d -m 755 /etc/systemd/system/demo-crm.service.d
install -m 644 "$APP/deploy/systemd/demo-crm.service.d/softphone.conf" /etc/systemd/system/demo-crm.service.d/softphone.conf
for u in demo-softphone.service demo-softphone.path demo-softphone.timer; do
  install -m 644 "$APP/deploy/systemd/$u" "/etc/systemd/system/$u"
done
systemctl daemon-reload
systemctl enable --now demo-softphone.path demo-softphone.timer >/dev/null 2>&1
# применить сразу (без изменений настройки Asterisk не перечитываются); сбой не должен останавливать выкладку
systemctl start demo-softphone.service || echo "softphone: применение номеров не удалось — journalctl -u demo-softphone" >&2
