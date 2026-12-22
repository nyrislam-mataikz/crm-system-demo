#!/bin/sh
# Вызов крон-маршрута CRM (systemd-таймер demo-cron@<имя>.timer). Секрет — из /etc/demo-crm/env.
set -eu
case "$1" in chat-media|call-recordings|reminders) ;; *) echo "неизвестная задача: $1"; exit 2 ;; esac
CRON_SECRET=$(sed -n 's/^CRON_SECRET=//p' /etc/demo-crm/env)
exec curl -fsS --max-time 70 -X POST -H "Authorization: Bearer $CRON_SECRET" "http://127.0.0.1:3000/api/cron/$1"
