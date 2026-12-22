#!/bin/sh
# Звонилка в CRM: Asterisk как WebRTC-шлюз между браузером и Sipuni. Первичная установка на сервере от root,
# повторный запуск безопасен:
#   sudo sh /opt/demo/bin/softphone-setup.sh
# SIP-номера сотрудников добавляет руководитель в CRM (Управление → Телефония); их применяет служба demo-softphone
# (см. softphone-lines-setup.sh и softphone-apply.sh). Старый /etc/demo-crm/sip.json, если есть, переносится туда один раз.
set -eu

if ! command -v asterisk >/dev/null 2>&1; then
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q asterisk >/dev/null
fi

# секрет для паролей браузеров — один раз
if ! grep -q '^SOFTPHONE_SECRET=' /etc/demo-crm/env; then
  echo "SOFTPHONE_SECRET=$(openssl rand -hex 32)" >> /etc/demo-crm/env
fi

# голос (RTP) — диапазон 10000–10999 (Asterisk сам отсекает чужие потоки); SIP с сервера Sipuni открывает служба применения
ufw allow 10000:10999/udp comment 'softphone rtp' >/dev/null

systemctl enable --now asterisk >/dev/null 2>&1

# папка номеров, перенос sip.json, службы применения; заново применить настройки целиком
sh /opt/demo/bin/softphone-lines-setup.sh
rm -f /etc/asterisk/.demo-lines.sha256
sh /opt/demo/bin/softphone-apply.sh
asterisk -rx 'pjsip show registrations' | grep -E 'sipuni-[0-9]+/' || true
echo "CRM подхватит новые настройки после перезапуска: sudo systemctl restart demo-crm"
