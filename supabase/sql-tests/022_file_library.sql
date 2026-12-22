-- Раздел «Файлы» (13.11): папки с фото и видео для клиентов. Видят руководитель и менеджеры, пишет только сервер;
-- загруженный файл не подменяется; сообщение клиенту ссылается на файл раздела, и срок хранения переписки его не удаляет.
-- Используются данные 001–003: a1 (руководитель), b1 (менеджер), c1 (замерщик), чат из 003.

create temp table fl (k text primary key, v uuid);
grant all on fl to authenticated, service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000b1"}', false);
end $$;

do $$
declare
  b1 constant uuid := '00000000-0000-0000-0000-0000000000b1';
  v_folder uuid;
  v_file uuid;
  v_gone uuid;
begin
  insert into public.file_folders (name, created_by) values ('Крашеная эмаль', b1) returning id into v_folder;
  begin
    insert into public.file_folders (name, created_by) values (' Крашеная эмаль  ', b1);
    raise exception 'две папки с одним названием';
  exception when unique_violation then null;
  end;
  insert into public.library_files (folder_id, storage_path, mime, kind, size_bytes, filename, created_by)
  values (v_folder, 'library/' || v_folder || '/' || gen_random_uuid() || '.jpg', 'image/jpeg', 'image', 1000, 'Образец.jpg', b1)
  returning id into v_file;
  insert into public.library_files (folder_id, storage_path, mime, kind, size_bytes, filename, created_by)
  values (v_folder, 'library/' || v_folder || '/' || gen_random_uuid() || '.mp4', 'video/mp4', 'video', 5000, 'Видео.mp4', b1)
  returning id into v_gone;
  update public.library_files set deleted_at = now(), deleted_by = b1 where id = v_gone;
  insert into fl values ('folder', v_folder), ('file', v_file), ('gone', v_gone);

  -- название и папку менять можно, сам файл — нет; удалённый не возвращается
  update public.library_files set filename = 'Эмаль белая.jpg' where id = v_file;
  begin
    update public.library_files set storage_path = 'library/' || v_folder || '/' || gen_random_uuid() || '.jpg' where id = v_file;
    raise exception 'подменили файл';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;
  begin
    update public.library_files set deleted_at = null, deleted_by = null where id = v_gone;
    raise exception 'вернули удалённый';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;
  begin
    delete from public.library_files where id = v_file;
    raise exception 'удалили строку';
  exception when insufficient_privilege then null;
  end;
  assert exists (select 1 from public.audit_log where table_name = 'library_files' and record_id = v_file::text and action = 'update'), 'в журнале';
end $$;
reset role;

-- менеджер видит папки и файлы (кроме удалённых), но писать не может; замерщик не видит
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert exists (select 1 from public.file_folders where id = (select v from fl where k = 'folder')), 'менеджер видит папку';
  assert exists (select 1 from public.library_files where id = (select v from fl where k = 'file')), 'менеджер видит файл';
  assert not exists (select 1 from public.library_files where id = (select v from fl where k = 'gone')), 'удалённый не видно';
  begin
    insert into public.file_folders (name, created_by) values ('Своя', '00000000-0000-0000-0000-0000000000b1');
    raise exception 'менеджер пишет напрямую';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false);
  assert not exists (select 1 from public.file_folders), 'замерщик папок не видит';
  assert not exists (select 1 from public.library_files), 'и файлов';
end $$;
reset role;

-- старое сообщение с файлом из раздела: срок хранения переписки файл раздела не удаляет
do $$
declare
  t record;
  v_path text := (select storage_path from public.library_files where id = (select v from fl where k = 'file'));
  v_msg uuid;
begin
  select id, channel_id, contact_id into t from public.chat_threads limit 1;
  insert into public.chat_messages (thread_id, channel_id, contact_id, direction, origin, external_id, type, media_mime, media_status, storage_path, status, msg_timestamp)
  values (t.id, t.channel_id, t.contact_id, 'out', 'app_echo', gen_random_uuid(), 'image', 'image/jpeg', 'stored', v_path, 'sent', now() - interval '400 days')
  returning id into v_msg;
  assert not exists (select 1 from public.svc_chat_file_retention_candidates(55, 90, 500) c where c.id = v_msg), 'файл раздела не кандидат на удаление';
  perform public.svc_mark_chat_files_expired(array[v_msg], '{}', 55, 90);
  assert (select media_status from public.chat_messages where id = v_msg) = 'stored', 'и не помечается удалённым';
  begin
    insert into public.chat_messages (thread_id, channel_id, contact_id, direction, origin, external_id, type, media_status, storage_path, status, msg_timestamp)
    values (t.id, t.channel_id, t.contact_id, 'out', 'app_echo', gen_random_uuid(), 'image', 'stored', 'library/../x.jpg', 'sent', now());
    raise exception 'путь вне раздела';
  exception when check_violation then null;
  end;
end $$;

select 'file library: ok' as result;
