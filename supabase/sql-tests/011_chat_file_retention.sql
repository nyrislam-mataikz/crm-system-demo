-- Срок хранения файлов переписки: видео — 55 дней, остальное — 90; только файлы чатов CRM и чатов amoCRM (amo/c-…).
-- Файлы, прикреплённые сотрудниками, и вложения из ленты amoCRM (amo/n-…) не трогаются. Права: только сервер.
-- Используются данные 001–009: b1 (менеджер), канал WhatsApp из 003.

create temp table rt (k text primary key, v uuid);
grant all on rt to authenticated, service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"webhook"}', false);
end $$;

-- сообщения с файлами: видео 60 и 50 дней назад, фото 95 и 80 дней назад
do $$
declare
  r jsonb;
  k text;
  n int := 0;
begin
  foreach k in array array['video60', 'video50', 'image95', 'image80'] loop
    n := n + 1;
    r := public.svc_ingest_chat_message(jsonb_build_object(
      'external_id', 'bbbbbbbb-0000-4000-8000-00000000110' || n,
      'channel_external_id', 'aaaaaaaa-0000-4000-8000-000000000001',
      'chat_type', 'whatsapp', 'chat_id', '7707555110' || n,
      'ts', to_char((now() - make_interval(days => substring(k from '[0-9]+')::int)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'type', regexp_replace(k, '[0-9]+', ''),
      'content_uri', 'https://store.wazzup24.com/' || k,
      'preview', k));
    insert into rt values (k, (r ->> 'message_id')::uuid);
  end loop;
end $$;
reset role;

-- файлы уже скачаны в хранилище
update public.chat_messages m set media_status = 'stored',
  media_mime = case when m.type = 'video' then 'video/mp4' else 'image/jpeg' end,
  storage_path = 'chat/' || m.channel_id || '/2026/08/' || gen_random_uuid() || case when m.type = 'video' then '.mp4' else '.jpg' end
where m.id in (select v from rt);

-- файлы сделки: из чатов amoCRM (c-), из ленты amoCRM (n-), прикреплённый сотрудником
do $$
declare
  v_deal uuid := (select id from public.deals where archived_at is null order by created_at limit 1);
  v uuid;
begin
  insert into rt values ('deal', v_deal);
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, note, uploaded_by, created_at)
  values (v_deal, 'deal/' || v_deal || '/amo/c-v60.mp4', 'video/mp4', 5000, 'Из amoCRM: видео', '00000000-0000-0000-0000-0000000000b1', now() - interval '60 days')
  returning id into v; insert into rt values ('f_video60', v);
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, note, uploaded_by, created_at)
  values (v_deal, 'deal/' || v_deal || '/amo/c-p95.jpg', 'image/jpeg', 5000, 'Из amoCRM: фото', '00000000-0000-0000-0000-0000000000b1', now() - interval '95 days')
  returning id into v; insert into rt values ('f_photo95', v);
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, note, uploaded_by, created_at)
  values (v_deal, 'deal/' || v_deal || '/amo/c-p80.jpg', 'image/jpeg', 5000, 'Из amoCRM: фото', '00000000-0000-0000-0000-0000000000b1', now() - interval '80 days')
  returning id into v; insert into rt values ('f_photo80', v);
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, note, uploaded_by, created_at)
  values (v_deal, 'deal/' || v_deal || '/amo/n-old.pdf', 'application/pdf', 5000, 'Из amoCRM: вложение', '00000000-0000-0000-0000-0000000000b1', now() - interval '200 days')
  returning id into v; insert into rt values ('f_note200', v);
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, note, uploaded_by, created_at)
  values (v_deal, 'deal/' || v_deal || '/contract-old.pdf', 'application/pdf', 5000, 'Договор', '00000000-0000-0000-0000-0000000000b1', now() - interval '200 days')
  returning id into v; insert into rt values ('f_staff200', v);
end $$;

set role service_role;
do $$ begin perform set_config('request.headers', '{"x-actor-kind":"cron"}', false); end $$;
do $$
declare
  got text[];
  v_chat uuid[];
  v_files uuid[];
begin
  select array_agg(rt.k order by rt.k) into got
  from public.svc_chat_file_retention_candidates(55, 90, 100) c join rt on rt.v = c.id;
  assert got = array['f_photo95', 'f_video60', 'image95', 'video60'], 'кандидаты: ' || coalesce(got::text, '{}');
  assert (select bool_and(case when c.kind = 'chat' then c.bucket = 'chat-media' else c.bucket = 'deal-files' end)
          from public.svc_chat_file_retention_candidates(55, 90, 100) c), 'хранилище по виду';

  -- отмечаем всё подряд: подходящие отмечаются, неподходящие (свежие, сотрудника, ленты) — нет
  v_chat := array[(select v from rt where k = 'video60'), (select v from rt where k = 'image95'), (select v from rt where k = 'video50'), (select v from rt where k = 'image80')];
  v_files := array[(select v from rt where k = 'f_video60'), (select v from rt where k = 'f_photo95'), (select v from rt where k = 'f_photo80'),
                   (select v from rt where k = 'f_note200'), (select v from rt where k = 'f_staff200')];
  assert public.svc_mark_chat_files_expired(v_chat, v_files, 55, 90) = 4, 'отмечены 4';
  assert public.svc_mark_chat_files_expired(v_chat, v_files, 55, 90) = 0, 'повтор ничего не меняет';
  assert not exists (select 1 from public.svc_chat_file_retention_candidates(55, 90, 100) c join rt on rt.v = c.id), 'больше не кандидаты';

  begin
    perform public.svc_chat_file_retention_candidates(1, 90, 100);
    raise exception 'слишком короткий срок';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.svc_mark_chat_files_expired(v_chat, v_files, 55, 1);
    raise exception 'слишком короткий срок';
  exception when invalid_parameter_value then null;
  end;
end $$;
reset role;

do $$
begin
  assert (select media_status from public.chat_messages where id = (select v from rt where k = 'video60')) = 'purged', 'видео 60 дней — удалено';
  assert (select media_status from public.chat_messages where id = (select v from rt where k = 'image95')) = 'purged', 'фото 95 дней — удалено';
  assert (select media_status from public.chat_messages where id = (select v from rt where k = 'video50')) = 'stored', 'видео 50 дней — осталось';
  assert (select media_status from public.chat_messages where id = (select v from rt where k = 'image80')) = 'stored', 'фото 80 дней — осталось';
  assert (select storage_path is not null from public.chat_messages where id = (select v from rt where k = 'video60')), 'запись переписки не меняется';
  assert (select expired and deleted_at is not null and deleted_by is null from public.deal_files where id = (select v from rt where k = 'f_video60')), 'файл amo-чата — по сроку';
  assert (select deleted_at is null from public.deal_files where id = (select v from rt where k = 'f_photo80')), 'фото 80 дней — осталось';
  assert (select deleted_at is null from public.deal_files where id = (select v from rt where k = 'f_note200')), 'вложение ленты amoCRM — не трогается';
  assert (select deleted_at is null from public.deal_files where id = (select v from rt where k = 'f_staff200')), 'файл сотрудника — не трогается';
  assert exists (select 1 from public.audit_log where table_name = 'deal_files' and record_id = (select v from rt where k = 'f_video60')::text
                 and action = 'update' and actor_kind = 'cron'), 'в журнале: удалено по сроку, кем — крон';

  -- удалённый сотрудником — как раньше; «по сроку» с автором и без даты — нельзя
  update public.deal_files set deleted_at = now(), deleted_by = '00000000-0000-0000-0000-0000000000b1' where id = (select v from rt where k = 'f_photo80');
  begin
    insert into public.deal_files (deal_id, storage_path, mime, size_bytes, note, uploaded_by, expired)
    values ((select v from rt where k = 'deal'), 'deal/x/bad.jpg', 'image/jpeg', 1, 'x', '00000000-0000-0000-0000-0000000000b1', true);
    raise exception 'по сроку без даты удаления';
  exception when check_violation then null;
  end;
  begin
    insert into public.deal_files (deal_id, storage_path, mime, size_bytes, note, uploaded_by, deleted_at, deleted_by, expired)
    values ((select v from rt where k = 'deal'), 'deal/x/bad2.jpg', 'image/jpeg', 1, 'x', '00000000-0000-0000-0000-0000000000b1', now(), '00000000-0000-0000-0000-0000000000b1', true);
    raise exception 'по сроку и сотрудником одновременно';
  exception when check_violation then null;
  end;
end $$;

-- менеджер: удалённого по сроку не видит и вызывать функции не может
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert not exists (select 1 from public.deal_files where id = (select v from rt where k = 'f_video60')), 'удалённый по сроку не виден';
  begin
    perform public.svc_chat_file_retention_candidates(55, 90, 10);
    raise exception 'менеджер вызывает функцию сервера';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.svc_mark_chat_files_expired(null, null, 55, 90);
    raise exception 'менеджер вызывает функцию сервера';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'chat file retention: ok' as result;
