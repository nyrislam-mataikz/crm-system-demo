#!/bin/sh
# Резервная копия: база (pg_dump) и файлы (хранилище), зашифрованные публичным ключом age.
# Расшифровать можно только закрытым ключом, который хранится у руководства / разработчика — не на сервере.
# База — каждую ночь, 14 дней (копия — несколько МБ). Файлы — раз в неделю, одна последняя копия (полный архив
# хранилища: фото и документы сделок, переписка, записи звонков); образ всего сервера дополнительно хранит хостинг.
# Таймер запускает скрипт каждую ночь; копия файлов делается, если последней больше 6 дней. Восстановление — docs/deploy.md.
set -eu
DIR=/var/backups/demo
RECIPIENT=$(cat /etc/demo-crm/backup-recipient.txt)
STAMP=$(date -u +%Y%m%d-%H%M)
STORAGE=/opt/demo/supabase/volumes/storage
umask 077
mkdir -p "$DIR"
docker exec supabase-db pg_dump -U postgres -d postgres -Fc --no-owner | age -r "$RECIPIENT" > "$DIR/db-$STAMP.dump.age"
find "$DIR" -type f -name 'db-*.age' -mtime +14 -delete
db="копия базы $STAMP: $(du -sh "$DIR/db-$STAMP.dump.age" | cut -f1)"

# копий файлов остаётся одна — самая новая (по дате в имени)
ls -1 "$DIR"/files-*.age 2>/dev/null | sort -r | tail -n +2 | xargs -r rm -f
if [ -n "$(find "$DIR" -maxdepth 1 -type f -name 'files-*.age' -mtime -6)" ]; then
  echo "$db; копия файлов — не сегодня (раз в неделю)"
  exit 0
fi

# копия файлов — только если на диске останется запас (размер хранилища + 2 ГБ), иначе диск переполнится и CRM встанет
need=$(( $(du -sk "$STORAGE" | cut -f1) + 2097152 ))
free=$(df -Pk "$DIR" | awk 'NR==2 {print $4}')
if [ "$free" -lt "$need" ]; then
  # прошлую копию файлов убираем заранее (образ сервера есть у хостинга) — и проверяем снова
  find "$DIR" -maxdepth 1 -type f -name 'files-*.age' -delete
  free=$(df -Pk "$DIR" | awk 'NR==2 {print $4}')
fi
if [ "$free" -lt "$need" ]; then
  echo "ВНИМАНИЕ: мало места на диске — копия файлов $STAMP не сделана (свободно $((free / 1024)) МБ, нужно $((need / 1024)) МБ)" >&2
  exit 1
fi
# пишем во временный файл: недописанный архив (сбой посреди ночи) не считается копией и не вытесняет целую
PART="$DIR/files-$STAMP.tar.gz.age.part"
trap 'rm -f "$PART"' EXIT
tar -C /opt/demo/supabase/volumes -cz storage | age -r "$RECIPIENT" > "$PART"
mv "$PART" "$DIR/files-$STAMP.tar.gz.age"
# остаётся одна копия файлов — новая
find "$DIR" -maxdepth 1 -type f -name 'files-*.age' ! -name "files-$STAMP.tar.gz.age" -delete
echo "$db; копия файлов: $(du -sh "$DIR/files-$STAMP.tar.gz.age" | cut -f1); на диске свободно $(df -Ph "$DIR" | awk 'NR==2 {print $4}')"
