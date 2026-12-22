-- ИИ-помощник в WhatsApp (вкладка «ИИ» у руководителя). Отвечает клиентам через то же подключение WhatsApp (мост),
-- по инструкции и базе знаний руководителя, модель — Google Gemini. Здесь — хранение и очередь, логика — в приложении.
--  • ai_settings — одна строка: включён ли, инструкция, когда отвечать, задержка, пауза после ответа менеджера.
--  • ai_knowledge — база знаний (записи «заголовок — текст»), мягкое удаление.
--  • app.ai_reply_jobs — очередь ответов: каждое новое сообщение клиента откладывает ответ (несколько сообщений подряд —
--    один ответ). Обрабатывает сервер CRM; повтор после сбоя безопасен (ответ на одно и то же — один раз).
--  • ai_runs — журнал работы ИИ без текста переписки (ответил, передал менеджеру, промолчал из-за файла, ошибка).
--  • chat_threads.ai_paused_until — ИИ в этом чате: null — отвечает, 'infinity' — выключен, дата — молчит до неё.
--  • chat_messages: origin 'ai' — ответ ИИ (без сотрудника, author_name «ИИ»); transcript — расшифровка голосового.

-- ── Настройки ──
create table public.ai_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  instructions text not null default '' check (char_length(instructions) <= 20000),
  schedule text not null default 'always' check (schedule in ('always', 'off_hours', 'work_hours')),
  reply_delay_sec smallint not null default 15 check (reply_delay_sec between 5 and 120),
  manager_pause_min smallint not null default 120 check (manager_pause_min between 0 and 1440),
  handoff_enabled boolean not null default true,
  version int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id)
);
insert into public.ai_settings (id) values (true);

create trigger ai_settings_touch before update on public.ai_settings
  for each row execute function app.tg_touch_updated_at();
create trigger ai_settings_version before update on public.ai_settings
  for each row execute function app.tg_bump_version();
create trigger ai_settings_no_delete before delete on public.ai_settings
  for each row execute function app.tg_no_delete();
create trigger ai_settings_audit after update on public.ai_settings
  for each row execute function app.tg_audit();

alter table public.ai_settings enable row level security;
revoke all on public.ai_settings from public, anon, authenticated, service_role;
grant select on public.ai_settings to authenticated;
grant select, update on public.ai_settings to service_role;
create policy ai_settings_select on public.ai_settings for select to authenticated
  using ((select app.effective_role()) = 'admin');

-- ── База знаний ──
create table public.ai_knowledge (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  content text not null check (char_length(btrim(content)) between 1 and 20000),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id),
  check ((deleted_at is null) = (deleted_by is null))
);
create index ai_knowledge_live_idx on public.ai_knowledge (created_at) where deleted_at is null;

-- автор и время создания не меняются; удалённая запись не возвращается и не правится
create or replace function app.tg_ai_knowledge_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.created_by <> old.created_by or new.created_at <> old.created_at or old.deleted_at is not null then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create trigger ai_knowledge_guard before update on public.ai_knowledge
  for each row execute function app.tg_ai_knowledge_guard();
create trigger ai_knowledge_touch before update on public.ai_knowledge
  for each row execute function app.tg_touch_updated_at();
create trigger ai_knowledge_version before update on public.ai_knowledge
  for each row execute function app.tg_bump_version();
create trigger ai_knowledge_no_delete before delete on public.ai_knowledge
  for each row execute function app.tg_no_delete();
create trigger ai_knowledge_audit after insert or update on public.ai_knowledge
  for each row execute function app.tg_audit();

alter table public.ai_knowledge enable row level security;
revoke all on public.ai_knowledge from public, anon, authenticated, service_role;
grant select on public.ai_knowledge to authenticated;
grant select, insert, update on public.ai_knowledge to service_role;
create policy ai_knowledge_select on public.ai_knowledge for select to authenticated
  using ((select app.effective_role()) = 'admin' and deleted_at is null);

-- ── Чат: пауза ИИ ──
alter table public.chat_threads add column ai_paused_until timestamptz;
comment on column public.chat_threads.ai_paused_until is
  'ИИ в этом чате: null — отвечает; infinity — выключен; дата — молчит до неё (передал менеджеру)';

-- ── Сообщения ИИ и расшифровки голосовых ──
alter table public.chat_messages add column transcript text check (char_length(transcript) <= 5000);
alter table public.chat_messages drop constraint chat_messages_origin_check;
alter table public.chat_messages add constraint chat_messages_origin_check
  check (origin in ('customer', 'crm', 'app_echo', 'system', 'ai'));
alter table public.chat_messages drop constraint chat_messages_check;
alter table public.chat_messages add constraint chat_messages_check
  check ((direction = 'in' and origin in ('customer', 'system')) or (direction = 'out' and origin in ('crm', 'app_echo', 'ai')));
alter table public.chat_messages drop constraint chat_messages_check3;
alter table public.chat_messages add constraint chat_messages_check3
  check (external_id is not null or duplicate_of is not null or (origin in ('crm', 'ai') and status in ('pending', 'failed', 'unknown')));
-- ответ ИИ — без сотрудника; ключ повтора обязателен: повтор того же ответа не создаёт вторую строку
alter table public.chat_messages add constraint chat_messages_ai_check
  check (origin <> 'ai' or (sender_id is null and client_msg_id is not null));
create unique index chat_messages_ai_client_msg_idx on public.chat_messages (client_msg_id) where origin = 'ai';

-- ── Очередь ответов ──
create table app.ai_reply_jobs (
  thread_id uuid primary key references public.chat_threads (id) on delete cascade,
  due_at timestamptz not null,
  attempts smallint not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);
-- служебная таблица сервера (схема app, как лимиты частоты): клиентам недоступна, удаление готовых задач — нормально
alter table app.ai_reply_jobs enable row level security;
revoke all on app.ai_reply_jobs from public, anon, authenticated, service_role;
grant select, insert, update, delete on app.ai_reply_jobs to service_role;

-- ── Журнал работы ИИ (без текста переписки) ──
create table public.ai_runs (
  id bigint generated always as identity primary key,
  thread_id uuid references public.chat_threads (id) on delete set null,
  outcome text not null check (outcome in ('replied', 'handoff', 'skipped_media', 'no_answer', 'error', 'quota')),
  model text check (char_length(model) <= 80),
  tokens_in int check (tokens_in >= 0),
  tokens_out int check (tokens_out >= 0),
  error text check (char_length(error) <= 300),
  created_at timestamptz not null default now()
);
create index ai_runs_created_idx on public.ai_runs (created_at desc);
alter table public.ai_runs enable row level security;
revoke all on public.ai_runs from public, anon, authenticated, service_role;
grant select on public.ai_runs to authenticated;
grant select, insert on public.ai_runs to service_role;
create policy ai_runs_select on public.ai_runs for select to authenticated
  using ((select app.effective_role()) = 'admin');

-- ── Очередь: поставить (каждое новое сообщение отодвигает ответ), взять, завершить ──
-- Возвращает задержку в секундах (0 — ИИ выключен, в очередь не ставим).
create or replace function public.svc_ai_enqueue(p_thread_ids uuid[], p_delay_sec int) returns int
language plpgsql set search_path = '' as $$
declare
  v_s record;
  v_delay int;
begin
  select s.enabled, s.reply_delay_sec into v_s from public.ai_settings s where s.id;
  if not coalesce(v_s.enabled, false) then
    return 0;
  end if;
  v_delay := greatest(1, least(coalesce(p_delay_sec, v_s.reply_delay_sec, 15), 300));
  insert into app.ai_reply_jobs as j (thread_id, due_at)
  select distinct t, now() + make_interval(secs => v_delay)
  from unnest(p_thread_ids) as t
  where exists (select 1 from public.chat_threads c where c.id = t)
  -- взятую в работу задачу не разблокируем: её закончит тот, кто взял, и увидит, что срок сдвинулся
  on conflict (thread_id) do update set due_at = excluded.due_at, attempts = 0;
  return v_delay;
end
$$;

create or replace function public.svc_ai_claim_jobs(p_limit int)
returns table (job_thread_id uuid, job_due_at timestamptz, job_attempts smallint)
language plpgsql set search_path = '' as $$
begin
  return query
  with c as (
    select j.thread_id
    from app.ai_reply_jobs j
    where j.due_at <= now() and (j.locked_until is null or j.locked_until < now())
    order by j.due_at
    limit greatest(1, least(coalesce(p_limit, 5), 20))
    for update skip locked
  )
  update app.ai_reply_jobs j
  set locked_until = now() + interval '3 minutes', attempts = j.attempts + 1
  from c
  where j.thread_id = c.thread_id
  returning j.thread_id, j.due_at, j.attempts;
end
$$;

-- p_retry_sec null — готово (удалить); число — повторить через столько секунд.
-- Если пока шла работа клиент написал ещё (срок сдвинулся) — задача остаётся и просто разблокируется.
create or replace function public.svc_ai_finish_job(p_thread_id uuid, p_due_at timestamptz, p_retry_sec int) returns void
language plpgsql set search_path = '' as $$
begin
  if p_retry_sec is null then
    delete from app.ai_reply_jobs where thread_id = p_thread_id and due_at = p_due_at;
  else
    update app.ai_reply_jobs
    set due_at = now() + make_interval(secs => greatest(5, least(p_retry_sec, 3600))), locked_until = null
    where thread_id = p_thread_id and due_at = p_due_at;
  end if;
  update app.ai_reply_jobs set locked_until = null where thread_id = p_thread_id and due_at <> p_due_at;
end
$$;

-- ── Ответ ИИ: строка «отправляется» (как у ответа из CRM, но без сотрудника и без «кто ответил — тот ответственный») ──
create or replace function public.svc_create_ai_chat_message(p_thread_id uuid, p_client_msg_id uuid, p_body text, p_preview text)
returns jsonb
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_existing record;
  v_thread record;
  v_channel record;
  v_msg_id uuid;
begin
  perform set_config('app.actor_id', '', true);
  perform set_config('app.actor_kind', 'system', true);
  if p_client_msg_id is null or coalesce(btrim(p_body), '') = '' or char_length(p_body) > 10000 then
    raise exception 'invalid' using errcode = '22023';
  end if;

  select m.id, m.status into v_existing from public.chat_messages m where m.origin = 'ai' and m.client_msg_id = p_client_msg_id;
  if found then
    return jsonb_build_object('message_id', v_existing.id, 'existing', true, 'status', v_existing.status);
  end if;

  select t.id, t.channel_id, t.contact_id, t.deal_id, t.chat_type, t.chat_id into v_thread
  from public.chat_threads t where t.id = p_thread_id
  for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  select c.external_id, c.state, c.enabled, c.provider into v_channel from public.chat_channels c where c.id = v_thread.channel_id;
  if not v_channel.enabled or v_channel.state <> 'active' then
    raise exception 'guard:chat_channel_unavailable' using errcode = 'P0001';
  end if;

  insert into public.chat_messages (
    thread_id, channel_id, contact_id, deal_id, direction, origin, client_msg_id, author_name, type, body,
    media_status, status, status_at, msg_timestamp
  )
  values (
    v_thread.id, v_thread.channel_id, v_thread.contact_id, v_thread.deal_id, 'out', 'ai', p_client_msg_id, 'ИИ', 'text', p_body,
    'none', 'pending', now(), now()
  )
  returning id into v_msg_id;

  update public.chat_threads t set
    last_message_at = greatest(t.last_message_at, now()),
    last_message_preview = left(p_preview, 200),
    last_message_direction = 'out'
  where t.id = v_thread.id;

  return jsonb_build_object(
    'message_id', v_msg_id,
    'existing', false,
    'status', 'pending',
    'channel_external_id', v_channel.external_id,
    'provider', v_channel.provider,
    'chat_type', v_thread.chat_type,
    'chat_id', v_thread.chat_id,
    'claimed', false
  );
end
$$;

-- ── ИИ в чате: выключить / включить / пауза; p_await — вернуть «ждёт ответа» (ИИ передал диалог менеджеру) ──
create or replace function public.svc_set_thread_ai(p_thread_id uuid, p_paused_until timestamptz, p_await boolean) returns void
language plpgsql set search_path = '' as $$
begin
  update public.chat_threads t set
    ai_paused_until = p_paused_until,
    awaiting_reply_since = case when p_await then coalesce(t.awaiting_reply_since, now()) else t.awaiting_reply_since end
  where t.id = p_thread_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
end
$$;

-- ── Отправка: подтверждение и сбой — и для ответов ИИ ──
create or replace function public.svc_finalize_outbound_chat_message(p_message_id uuid, p_external_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_msg record;
  v_other record;
  v_ev record;
begin
  perform pg_advisory_xact_lock(hashtextextended('chat_msg:' || p_external_id::text, 0));
  select m.id, m.thread_id, m.external_id into v_msg from public.chat_messages m where m.id = p_message_id and m.origin in ('crm', 'ai') for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_msg.external_id is not null then
    return; -- эхо уже «усыновило» строку
  end if;

  select m.id, m.status into v_other from public.chat_messages m where m.external_id = p_external_id;
  if found then
    update public.chat_messages set duplicate_of = v_other.id, status = app.chat_next_status(status, coalesce(v_other.status, 'accepted')), status_at = now()
    where id = v_msg.id;
  else
    update public.chat_messages set external_id = p_external_id, status = app.chat_next_status(status, 'accepted'), status_at = now()
    where id = v_msg.id;
    for v_ev in select e.* from public.chat_status_events e where e.external_id = p_external_id order by e.occurred_at, e.id loop
      perform app.chat_apply_status(p_external_id, v_ev.status, v_ev.occurred_at, v_ev.error_code, v_ev.error_text);
    end loop;
  end if;

  -- ответ отправлен: клиент больше не «ждёт ответа»
  update public.chat_threads t set last_outbound_at = now(), awaiting_reply_since = null where t.id = v_msg.thread_id;
end
$$;

create or replace function public.svc_fail_outbound_chat_message(p_message_id uuid, p_status text, p_error_code text, p_error_text text)
returns void
language plpgsql set search_path = '' as $$
begin
  if p_status not in ('failed', 'unknown') then
    raise exception 'invalid' using errcode = '22023';
  end if;
  update public.chat_messages set
    status = p_status,
    status_at = now(),
    failed_at = case when p_status = 'failed' then now() end,
    error_code = left(p_error_code, 64),
    error_text = left(p_error_text, 300)
  where id = p_message_id and origin in ('crm', 'ai') and status = 'pending';
end
$$;

-- ── Приём сообщений: эхо ответа ИИ «усыновляется» так же, как эхо ответа сотрудника ──
create or replace function public.svc_ingest_chat_message(p_msg jsonb) returns jsonb
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_ext uuid := (p_msg ->> 'external_id')::uuid;
  v_channel record;
  v_chat_type text := p_msg ->> 'chat_type';
  v_chat_id text := p_msg ->> 'chat_id';
  v_ts timestamptz := (p_msg ->> 'ts')::timestamptz;
  v_type text := p_msg ->> 'type';
  v_echo boolean := coalesce((p_msg ->> 'is_echo')::boolean, false);
  -- история переписки при подключении WhatsApp: ни новых заявок, ни «ждёт ответа», ни «непрочитано»
  v_history boolean := coalesce((p_msg ->> 'history')::boolean, false);
  -- эхо сообщения, отправленного из CRM через мост (автор известен мосту, не Wazzup)
  v_own boolean := coalesce((p_msg ->> 'own')::boolean, false);
  -- сообщения, которые WhatsApp дослал при подключении (могли уже прийти через Wazzup)
  v_catchup boolean := coalesce((p_msg ->> 'catchup')::boolean, false);
  v_contact_in jsonb := coalesce(p_msg -> 'contact', '{}'::jsonb);
  v_name text := nullif(left(v_contact_in ->> 'name', 120), '');
  v_username text := nullif(left(v_contact_in ->> 'username', 100), '');
  v_phone text := case when v_contact_in ->> 'phone' ~ '^\+[1-9][0-9]{7,14}$' then v_contact_in ->> 'phone' end;
  v_author uuid;
  v_e164 text;
  v_key text;
  v_existing record;
  v_contact record;
  v_contact_id uuid;
  v_merged uuid;
  v_hops int := 0;
  v_thread record;
  v_deal_id uuid;
  v_deal_number bigint;
  v_deal_created boolean := false;
  v_msg_id uuid;
  v_counts boolean;
  v_status text;
begin
  perform set_config('app.actor_id', '', true);
  perform set_config('app.actor_kind', 'webhook', true);

  if v_ext is null or v_ts is null or v_chat_id is null or v_type is null then
    raise exception 'invalid' using errcode = '22023';
  end if;
  if v_chat_type not in ('whatsapp', 'telegram', 'instagram', 'vk', 'avito', 'viber', 'max') then
    -- группы и неизвестные мессенджеры — не заявки
    return jsonb_build_object('status', 'ignored');
  end if;

  select c.id, c.enabled into v_channel from public.chat_channels c where c.external_id = (p_msg ->> 'channel_external_id')::uuid;
  if not found then
    return jsonb_build_object('status', 'unknown_channel');
  end if;
  if not v_channel.enabled then
    return jsonb_build_object('status', 'ignored');
  end if;

  -- повтор, правка или удаление уже принятого сообщения
  select m.id, m.edited_body, m.deleted_at into v_existing from public.chat_messages m where m.external_id = v_ext;
  if found then
    if coalesce((p_msg ->> 'is_deleted')::boolean, false) then
      update public.chat_messages set deleted_at = coalesce(deleted_at, now()) where id = v_existing.id and deleted_at is null;
      return jsonb_build_object('status', 'deleted', 'message_id', v_existing.id);
    elsif coalesce((p_msg ->> 'is_edited')::boolean, false) and (p_msg ->> 'body') is distinct from v_existing.edited_body then
      update public.chat_messages set edited_body = left(p_msg ->> 'body', 10000), edited_at = now() where id = v_existing.id;
      return jsonb_build_object('status', 'edited', 'message_id', v_existing.id);
    end if;
    return jsonb_build_object('status', 'duplicate', 'message_id', v_existing.id);
  end if;
  -- удаление сообщения, которого в CRM нет (например, старше подтянутой истории) — нечего удалять
  if coalesce((p_msg ->> 'is_deleted')::boolean, false) then
    return jsonb_build_object('status', 'ignored');
  end if;

  -- Блокировки по ключам собеседника в одном порядке: два одновременных сообщения от одного человека
  -- дают одного клиента и одну сделку. 'contact_phone:' — тот же ключ, что у ручного создания сделки.
  v_e164 := case
    when v_chat_type in ('whatsapp', 'viber') and v_chat_id ~ '^[1-9][0-9]{7,14}$' then '+' || v_chat_id
    else v_phone
  end;
  for v_key in
    select distinct k from unnest(array['chat:' || v_chat_type || ':' || v_chat_id, 'contact_phone:' || v_e164, 'chat_msg:' || v_ext::text]) as k
    where k is not null
    order by k
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  end loop;

  select m.id into v_msg_id from public.chat_messages m where m.external_id = v_ext;
  if found then
    return jsonb_build_object('status', 'duplicate', 'message_id', v_msg_id);
  end if;

  -- История и досланное при подключении: то же сообщение могло уже прийти через Wazzup — у него другой id.
  -- Совпадение: тот же чат и направление, тот же вид, время ±2 минуты, у текста — тот же текст (исходный или исправленный).
  if v_history or v_catchup then
    select m.id into v_msg_id
    from public.chat_messages m
    join public.chat_threads t on t.id = m.thread_id
    where t.channel_id = v_channel.id and t.chat_type = v_chat_type and t.chat_id = v_chat_id
      and m.direction = case when v_echo then 'out' else 'in' end
      and m.type = v_type
      and m.msg_timestamp between v_ts - interval '2 minutes' and v_ts + interval '2 minutes'
      and m.duplicate_of is null
      and (v_type <> 'text' or m.body = left(p_msg ->> 'body', 10000) or m.edited_body = left(p_msg ->> 'body', 10000))
    order by abs(extract(epoch from m.msg_timestamp - v_ts))
    limit 1;
    if found then
      return jsonb_build_object('status', 'duplicate', 'message_id', v_msg_id);
    end if;
  end if;

  -- ── Клиент: чат → телефон → новый ──
  select h.contact_id into v_contact_id from public.contact_handles h where h.chat_type = v_chat_type and h.chat_id = v_chat_id;
  if v_contact_id is null and v_e164 is not null then
    select c.id into v_contact_id
    from public.contacts c
    where c.phone_e164 = v_e164 or v_e164 = any (c.phones_extra)
    order by (c.archived_at is null) desc, c.created_at
    limit 1;
  end if;
  while v_contact_id is not null and v_hops < 5 loop
    select c.merged_into_id into v_merged from public.contacts c where c.id = v_contact_id;
    exit when v_merged is null;
    v_contact_id := v_merged;
    v_hops := v_hops + 1;
  end loop;

  if v_contact_id is null then
    insert into public.contacts (full_name, phone_e164, messenger_name, source_channel)
    values (
      coalesce(case when v_name ~ '^\+?[0-9 ()-]+$' then null else v_name end, ''),
      v_e164, v_name, app.chat_source(v_chat_type)
    )
    returning id into v_contact_id;
  else
    -- дополнить пустое (имя, которое ввёл менеджер, не перезаписываем); версия меняется только при реальных изменениях
    select c.* into v_contact from public.contacts c where c.id = v_contact_id for update;
    if (case when v_contact.full_name = '' and v_name is not null and v_name !~ '^\+?[0-9 ()-]+$' then v_name else v_contact.full_name end,
        coalesce(v_contact.phone_e164, case when not exists (select 1 from public.contacts x where x.phone_e164 = v_e164 and x.id <> v_contact_id) then v_e164 end),
        coalesce(v_name, v_contact.messenger_name))
       is distinct from (v_contact.full_name, v_contact.phone_e164, v_contact.messenger_name) then
      update public.contacts set
        full_name = case when full_name = '' and v_name is not null and v_name !~ '^\+?[0-9 ()-]+$' then v_name else full_name end,
        phone_e164 = coalesce(phone_e164, case when not exists (select 1 from public.contacts x where x.phone_e164 = v_e164 and x.id <> v_contact_id) then v_e164 end),
        messenger_name = coalesce(v_name, messenger_name)
      where id = v_contact_id;
    end if;
  end if;
  select c.id, c.is_internal into v_contact from public.contacts c where c.id = v_contact_id;

  insert into public.contact_handles (contact_id, chat_type, chat_id, username)
  values (v_contact_id, v_chat_type, v_chat_id, v_username)
  on conflict (chat_type, chat_id) do update set username = coalesce(excluded.username, public.contact_handles.username);

  -- ── Чат ──
  insert into public.chat_threads as t (channel_id, contact_id, chat_type, chat_id, last_message_at)
  values (v_channel.id, v_contact_id, v_chat_type, v_chat_id, v_ts)
  on conflict (channel_id, chat_type, chat_id) do update set updated_at = now()
  returning t.* into v_thread;

  -- ── Сделка: открытая этого чата → любая открытая клиента → новая (только на сообщение клиента) ──
  if v_thread.deal_id is not null then
    select d.id, d.number into v_deal_id, v_deal_number
    from public.deals d where d.id = v_thread.deal_id and d.status = 'open' and d.archived_at is null;
  end if;
  if v_deal_id is null then
    select d.id, d.number into v_deal_id, v_deal_number
    from public.deals d
    where d.contact_id = v_contact_id and d.status = 'open' and d.archived_at is null
    order by d.updated_at desc
    limit 1;
  end if;
  if v_deal_id is null and not v_echo and not v_history and v_type <> 'system' and not v_contact.is_internal then
    select x.deal_id, x.deal_number into v_deal_id, v_deal_number from app.chat_create_deal(v_contact_id, v_channel.id, v_ts, v_chat_type) x;
    v_deal_created := true;
  end if;
  if v_deal_id is not null and v_deal_id is distinct from v_thread.deal_id then
    update public.chat_threads set deal_id = v_deal_id where id = v_thread.id;
  end if;

  -- ── Эхо ответа из CRM (сотрудника или ИИ), пришедшее раньше, чем сервер записал отправку: «усыновляем» ожидающую строку ──
  -- Отправленное из окна Wazzup — точно не наше. Автор (crmUserId) Wazzup передаёт не всегда (по ключу sidecar —
  -- никогда), поэтому текст сверяем по совпадению, а файл — только при совпадении автора: два файла подряд иначе
  -- можно перепутать местами.
  if v_echo and not coalesce((p_msg ->> 'sent_from_app')::boolean, false) then
    v_author := case when (p_msg ->> 'author_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                     then (p_msg ->> 'author_id')::uuid end;
    select m.id into v_msg_id
    from public.chat_messages m
    -- unknown — отправка «не подтверждена» (таймаут): эхо доказывает, что сообщение всё-таки ушло
    where m.thread_id = v_thread.id and m.origin in ('crm', 'ai') and m.status in ('pending', 'unknown')
      and m.external_id is null and m.duplicate_of is null and m.created_at > now() - interval '2 minutes'
      and case when v_type = 'text' then m.type = 'text' and m.body = p_msg ->> 'body'
               else m.type = v_type and (v_own or m.sender_id = v_author) end
    order by (m.sender_id = v_author) desc nulls last, m.created_at
    limit 1
    for update;
    if v_msg_id is not null then
      update public.chat_messages set external_id = v_ext, status_at = now(),
        status = app.chat_next_status(app.chat_next_status(status, 'accepted'),
                                      case when p_msg ->> 'status' = 'error' then 'failed' else p_msg ->> 'status' end)
      where id = v_msg_id;
      update public.chat_threads set last_outbound_at = greatest(coalesce(last_outbound_at, v_ts), v_ts), awaiting_reply_since = null
      where id = v_thread.id;
      return jsonb_build_object('status', 'adopted', 'message_id', v_msg_id, 'thread_id', v_thread.id);
    end if;
  end if;

  v_status := case
    when not v_echo then null
    when p_msg ->> 'status' = 'error' then 'failed'
    when p_msg ->> 'status' in ('sent', 'delivered', 'read') then p_msg ->> 'status'
    else 'sent'
  end;

  insert into public.chat_messages (
    thread_id, channel_id, contact_id, deal_id, direction, origin, external_id, author_name, type, body, quoted_external_id,
    content_uri, media_status, media_next_attempt_at, media_filename, loc_lat, loc_lng, status, status_at, error_code, error_text,
    msg_timestamp, raw
  )
  values (
    v_thread.id, v_channel.id, v_contact_id, coalesce(v_deal_id, v_thread.deal_id),
    case when v_echo then 'out' else 'in' end,
    case when v_echo then 'app_echo' else 'customer' end,
    v_ext, left(p_msg ->> 'author_name', 150), v_type, left(p_msg ->> 'body', 10000),
    (p_msg ->> 'quoted_external_id')::uuid,
    left(p_msg ->> 'content_uri', 2048),
    case when p_msg ->> 'content_uri' is not null then 'pending' else 'none' end,
    case when p_msg ->> 'content_uri' is not null then now() end,
    left(p_msg ->> 'filename', 200),
    round((p_msg -> 'location' ->> 'lat')::numeric, 6), round((p_msg -> 'location' ->> 'lng')::numeric, 6),
    v_status, case when v_status is not null then v_ts end,
    case when v_status = 'failed' then left(p_msg -> 'error' ->> 'code', 64) end,
    case when v_status = 'failed' then left(p_msg -> 'error' ->> 'text', 300) end,
    v_ts,
    case when v_type in ('unknown', 'unsupported') then p_msg -> 'raw' end
  )
  returning id into v_msg_id;

  -- ── Состояние чата ──
  -- «ждёт ответа» и «непрочитано» — от любого сообщения клиента, кроме системного
  v_counts := not v_echo and v_type <> 'system' and not v_history;
  update public.chat_threads t set
    last_message_at = greatest(t.last_message_at, v_ts),
    last_message_preview = case when v_ts >= t.last_message_at then left(p_msg ->> 'preview', 200) else t.last_message_preview end,
    last_message_direction = case when v_ts >= t.last_message_at then (case when v_echo then 'out' else 'in' end) else t.last_message_direction end,
    last_inbound_at = case when not v_echo and v_type <> 'system' then greatest(coalesce(t.last_inbound_at, v_ts), v_ts) else t.last_inbound_at end,
    last_inbound_received_at = case when v_counts then now() else t.last_inbound_received_at end,
    -- самое раннее неотвеченное сообщение (доставка бывает не по порядку); ответ из приложения Wazzup — снимает
    awaiting_reply_since = case
      when v_counts then least(coalesce(t.awaiting_reply_since, v_ts), v_ts)
      when v_echo and not v_history then null
      else t.awaiting_reply_since
    end,
    last_outbound_at = case when v_echo then greatest(coalesce(t.last_outbound_at, v_ts), v_ts) else t.last_outbound_at end
  where t.id = v_thread.id;

  return jsonb_build_object(
    'status', 'inserted',
    'message_id', v_msg_id,
    'thread_id', v_thread.id,
    'contact_id', v_contact_id,
    'deal_id', v_deal_id,
    'deal_number', v_deal_number,
    'deal_created', v_deal_created,
    'media_pending', p_msg ->> 'content_uri' is not null
  );
end
$$;

-- ── Права: только сервер ──
revoke all on function public.svc_ai_enqueue(uuid[], int) from public, anon, authenticated;
revoke all on function public.svc_ai_claim_jobs(int) from public, anon, authenticated;
revoke all on function public.svc_ai_finish_job(uuid, timestamptz, int) from public, anon, authenticated;
revoke all on function public.svc_create_ai_chat_message(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.svc_set_thread_ai(uuid, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.svc_ai_enqueue(uuid[], int) to service_role;
grant execute on function public.svc_ai_claim_jobs(int) to service_role;
grant execute on function public.svc_ai_finish_job(uuid, timestamptz, int) to service_role;
grant execute on function public.svc_create_ai_chat_message(uuid, uuid, text, text) to service_role;
grant execute on function public.svc_set_thread_ai(uuid, timestamptz, boolean) to service_role;
