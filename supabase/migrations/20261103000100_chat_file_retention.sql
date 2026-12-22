-- Срок хранения файлов из переписки (решение руководства, 2026-11-03): видео — 55 дней (как в amoCRM), остальные
-- файлы — 90 дней; срок считается от даты сообщения. Касается только переписки: файлов WhatsApp в чатах CRM и файлов,
-- перенесённых из чатов amoCRM в «Файлы» сделки (путь deal/<сделка>/amo/c-…). Файлы, которые сотрудники прикрепили
-- к сделке сами (договоры, фото замера), и вложения из ленты amoCRM (amo/n-…) не удаляются.
-- Порядок: сервер берёт пачку кандидатов, удаляет файлы из хранилища и только потом отмечает строки — сбой между
-- шагами безопасен: неотмеченная строка придёт снова, повторное удаление уже удалённого файла ошибкой не считается.

-- сообщение: файл удалён по сроку (запись переписки остаётся)
alter table public.chat_messages drop constraint chat_messages_media_status_check;
alter table public.chat_messages add constraint chat_messages_media_status_check
  check (media_status in ('none', 'pending', 'stored', 'failed', 'too_large', 'rejected', 'expired', 'purged'));
create index chat_messages_media_retention_idx on public.chat_messages (msg_timestamp) where media_status = 'stored';

-- файл сделки: удалён сотрудником (deleted_by) или по сроку хранения (expired, без автора)
alter table public.deal_files add column expired boolean not null default false;
alter table public.deal_files drop constraint deal_files_check;
alter table public.deal_files add constraint deal_files_deleted_check
  check ((deleted_at is null and deleted_by is null and not expired)
      or (deleted_at is not null and (deleted_by is not null) <> expired));
create index deal_files_amo_chat_retention_idx on public.deal_files (created_at)
  where deleted_at is null and storage_path ~ '^deal/[0-9a-f-]{36}/amo/c-';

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
   where m.media_status = 'stored' and m.storage_path is not null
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

-- отметить удалёнными по сроку — только то, что действительно подходит (повторная проверка условий)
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
  where m.id = any (coalesce(p_chat_ids, '{}')) and m.media_status = 'stored'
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

revoke all on function public.svc_chat_file_retention_candidates(int, int, int) from public, anon, authenticated;
grant execute on function public.svc_chat_file_retention_candidates(int, int, int) to service_role;
revoke all on function public.svc_mark_chat_files_expired(uuid[], uuid[], int, int) from public, anon, authenticated;
grant execute on function public.svc_mark_chat_files_expired(uuid[], uuid[], int, int) to service_role;
