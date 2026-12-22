#!/bin/sh
# SIP-номера звонилки: применить к шлюзу Asterisk то, что руководитель сохранил в CRM (Управление → Телефония).
# Запускает служба demo-softphone.service от root — сразу после изменения файла номеров (demo-softphone.path)
# и раз в 3 минуты (demo-softphone.timer). Вручную: sudo sh /opt/demo/bin/softphone-apply.sh
# Настройки пересобираются только когда файл номеров изменился (по sha256), Asterisk перечитывает их только когда
# они действительно другие. В конце для CRM записывается status.json: вошёл ли каждый номер в Sipuni.
# Пароли не выводятся никуда: ни на экран, ни в журнал службы, ни в status.json.
set -eu
APP=/opt/demo/app
DIR=/var/lib/demo/softphone
ACCOUNTS=$DIR/accounts.json
STATUS=$DIR/status.json
STAMP=/etc/asterisk/.demo-lines.sha256
LINES="$APP/deploy/asterisk/lines.mjs"

command -v asterisk >/dev/null 2>&1 || { echo "asterisk не установлен — пропускаю"; exit 0; }
[ -d "$DIR" ] || { echo "нет $DIR — пропускаю"; exit 0; }
umask 077
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

applied=$(cat "$STAMP" 2>/dev/null || true)
failed=""
err=""
if [ -e "$ACCOUNTS" ] || [ -L "$ACCOUNTS" ]; then
  if hash=$(node "$LINES" snapshot "$ACCOUNTS" "$WORK/sip.json" 2>/dev/null); then
    if [ "$hash" != "$applied" ]; then
      mkdir "$WORK/conf"
      if ASTERISK_DIR="$WORK/conf" SIP_JSON="$WORK/sip.json" node "$APP/deploy/asterisk/render.mjs" >/dev/null 2>&1; then
        changed=0
        for f in "$WORK"/conf/*; do
          cmp -s "$f" "/etc/asterisk/$(basename "$f")" || changed=1
        done
        if [ "$changed" = 1 ]; then
          for f in "$WORK"/conf/*; do
            install -o root -g asterisk -m 640 "$f" "/etc/asterisk/$(basename "$f")"
          done
          # брандмауэр: SIP — только с сервера Sipuni (адрес мог смениться — правило добавится)
          server=$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).server)' "$WORK/sip.json")
          for ip in $(getent ahostsv4 "$server" | awk '{print $1}' | sort -u); do
            ufw allow proto udp from "$ip" to any port 5070 comment 'sipuni sip' >/dev/null
          done
          asterisk -rx 'core reload' >/dev/null 2>&1 || systemctl restart asterisk
          sleep 5 # регистрации в Sipuni
          echo "настройки шлюза обновлены"
        fi
        echo "$hash" > "$STAMP"
        applied=$hash
      else
        failed=$hash
        err=render_failed
        echo "шлюз не принял номера (render.mjs) — оставлены прежние настройки" >&2
      fi
    fi
  else
    err=bad_accounts
    echo "файл номеров не прочитан — оставлены прежние настройки" >&2
  fi
fi

# Самовосстановление: номер не вошёл в Sipuni (остановился, отклонён, не зарегистрирован) — регистрируем заново.
# Без этого звонки из CRM и на звонилку не идут, пока кто-то не заметит.
if asterisk -rx 'pjsip show registrations' 2>/dev/null | grep -E '^ *sipuni-[0-9]+/' | grep -qvE ' Registered '; then
  asterisk -rx 'pjsip send register *all' >/dev/null 2>&1 || true
  echo "регистрации в Sipuni перезапущены"
  sleep 5
fi

node "$LINES" status "$STATUS" "$applied" "$failed" "$err"
