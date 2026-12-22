-- Файлы для клиентов (решение заказчика 13.11): фото и видео образцов по папкам («Крашеная эмаль», «ЭКО Шпон», …), которые
-- менеджер отправляет клиенту из переписки в пару нажатий (кнопка «Скрипты» → «Файлы»). Раздел «Файлы» — общий для
-- всех сотрудников, как скрипты: добавляет любой менеджер или руководитель, переименовывает и удаляет — автор или
-- руководитель (проверка в приложении). Удаление — мягкое (видно в журнале), запись — только сервером.
-- Сами файлы лежат в хранилище переписки (chat-media) под library/…: отправленное клиенту сообщение ссылается на тот же
-- файл — копий нет, место на диске не растёт с каждой отправкой. Срок хранения файлов переписки их не трогает.

create table public.file_folders (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id),
  check ((deleted_at is null) = (deleted_by is null))
);
create unique index file_folders_name_uq on public.file_folders (lower(btrim(name))) where deleted_at is null;

create table public.library_files (
  id uuid primary key default gen_random_uuid(),
  folder_id uuid not null references public.file_folders (id),
  storage_path text not null unique check (storage_path ~ '^library/[0-9a-f-]{36}/[0-9a-f-]{36}\.[a-z0-9]{1,5}$'),
  mime text not null check (char_length(mime) between 3 and 100),
  kind text not null check (kind in ('image', 'video', 'audio', 'document')),
  size_bytes int not null check (size_bytes between 1 and 10485760),
  filename text check (char_length(filename) between 1 and 200),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id),
  check ((deleted_at is null) = (deleted_by is null))
);
create index library_files_folder_idx on public.library_files (folder_id, created_at) where deleted_at is null;

-- что загружено и кем — не меняется (меняются название и папка); удалённое не возвращается
create or replace function app.tg_library_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.created_by <> old.created_by or new.created_at <> old.created_at or old.deleted_at is not null then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  if tg_table_name = 'library_files'
     and (new.storage_path <> old.storage_path or new.mime <> old.mime or new.kind <> old.kind or new.size_bytes <> old.size_bytes) then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create trigger file_folders_guard before update on public.file_folders
  for each row execute function app.tg_library_guard();
create trigger file_folders_touch before update on public.file_folders
  for each row execute function app.tg_touch_updated_at();
create trigger file_folders_version before update on public.file_folders
  for each row execute function app.tg_bump_version();
create trigger file_folders_no_delete before delete on public.file_folders
  for each row execute function app.tg_no_delete();
create trigger file_folders_audit after insert or update on public.file_folders
  for each row execute function app.tg_audit();

create trigger library_files_guard before update on public.library_files
  for each row execute function app.tg_library_guard();
create trigger library_files_touch before update on public.library_files
  for each row execute function app.tg_touch_updated_at();
create trigger library_files_version before update on public.library_files
  for each row execute function app.tg_bump_version();
create trigger library_files_no_delete before delete on public.library_files
  for each row execute function app.tg_no_delete();
create trigger library_files_audit after insert or update on public.library_files
  for each row execute function app.tg_audit();

alter table public.file_folders enable row level security;
alter table public.library_files enable row level security;
revoke all on public.file_folders, public.library_files from public, anon, authenticated, service_role;
grant select on public.file_folders, public.library_files to authenticated;
grant select, insert, update on public.file_folders, public.library_files to service_role;
create policy file_folders_select on public.file_folders for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager') and deleted_at is null);
create policy library_files_select on public.library_files for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager') and deleted_at is null);

-- ── Сообщение клиенту может ссылаться на файл из раздела «Файлы» ──
alter table public.chat_messages drop constraint chat_messages_storage_path_check;
alter table public.chat_messages add constraint chat_messages_storage_path_check
  check (storage_path ~ '^chat/[0-9a-f-]{36}/[0-9]{4}/[0-9]{2}/[0-9a-f-]{36}\.[a-z0-9]{1,5}$'
         or storage_path ~ '^library/[0-9a-f-]{36}/[0-9a-f-]{36}\.[a-z0-9]{1,5}$');

-- срок хранения файлов переписки: файл из раздела «Файлы» общий — его не удаляем вместе со старым сообщением
create or replace function public.svc_chat_file_retention_candidates(p_video_days int, p_other_days int, p_limit int)
returns table (kind text, id uuid, bucket text, storage_path text)
language plpgsql stable set search_path = '' as $$
begin
  if p_video_days < 30 or p_other_days < 30 or p_limit < 1 or p_limit > 500 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  return query
  (select 'chat'::text, m.id, 'chat-media'::text, m.storage_path
   from public.chat_messages m
   where m.media_status = 'stored' and m.storage_path is not null and m.storage_path like 'chat/%'
     and m.msg_timestamp < now() - make_interval(days => case
       when m.type = 'video' or m.media_mime like 'video/%' then p_video_days else p_other_days end)
   order by m.msg_timestamp
   limit p_limit)
  union all
  (select 'deal_file'::text, f.id, 'deal-files'::text, f.storage_path
   from public.deal_files f
   where f.deleted_at is null and f.storage_path ~ '^deal/[0-9a-f-]{36}/amo/c-'
     and f.created_at < now() - make_interval(days => case when f.mime like 'video/%' then p_video_days else p_other_days end)
   order by f.created_at
   limit p_limit);
end
$$;

create or replace function public.svc_mark_chat_files_expired(p_chat_ids uuid[], p_file_ids uuid[], p_video_days int, p_other_days int)
returns int
language plpgsql set search_path = '' as $$
declare
  v_chat int;
  v_files int;
begin
  if p_video_days < 30 or p_other_days < 30 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  update public.chat_messages m set media_status = 'purged'
  where m.id = any (coalesce(p_chat_ids, '{}')) and m.media_status = 'stored' and m.storage_path like 'chat/%'
    and m.msg_timestamp < now() - make_interval(days => case
      when m.type = 'video' or m.media_mime like 'video/%' then p_video_days else p_other_days end);
  get diagnostics v_chat = row_count;
  update public.deal_files f set deleted_at = now(), expired = true
  where f.id = any (coalesce(p_file_ids, '{}')) and f.deleted_at is null and f.storage_path ~ '^deal/[0-9a-f-]{36}/amo/c-'
    and f.created_at < now() - make_interval(days => case when f.mime like 'video/%' then p_video_days else p_other_days end);
  get diagnostics v_files = row_count;
  return v_chat + v_files;
end
$$;
