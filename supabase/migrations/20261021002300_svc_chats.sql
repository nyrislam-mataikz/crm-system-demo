-- Серверные операции переписки (Wazzup): одна функция = одна транзакция. SECURITY INVOKER, EXECUTE только у service_role.
-- Вебхук Wazzup вызывает приём сообщений до ответа 200; повторы отсекаются по messageId (external_id).
-- Права сотрудника на отправку проверяет код сервера до вызова.

-- ── Статус доставки: только вперёд ──
-- pending/unknown < accepted < sent < delivered < read; failed — из ранних статусов,
-- а «доставлено/прочитано» после failed значит, что сообщение всё-таки дошло.
create or replace function app.chat_status_rank(p_status text) returns int
language sql immutable set search_path = '' as $$
  select case p_status
    when 'pending' then 0
    when 'unknown' then 0
    when 'accepted' then 1
    when 'sent' then 2
    when 'delivered' then 3
    when 'read' then 4
    else -1
  end
$$;

create or replace function app.chat_next_status(p_cur text, p_inc text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_inc is null or p_inc not in ('accepted', 'sent', 'delivered', 'read', 'failed') then p_cur
    when p_cur is null then p_inc
    when p_inc = 'failed' then case when p_cur in ('pending', 'unknown', 'accepted', 'sent') then 'failed' else p_cur end
    when p_cur = 'failed' then case when p_inc in ('delivered', 'read') then p_inc else p_cur end
    when app.chat_status_rank(p_inc) > app.chat_status_rank(p_cur) then p_inc
    else p_cur
  end
$$;

-- Применить событие статуса к исходящему сообщению. 1 — статус изменился.
create or replace function app.chat_apply_status(p_external_id uuid, p_status text, p_at timestamptz, p_error_code text, p_error_text text)
returns int
language plpgsql set search_path = '' as $$
declare
  v_msg record;
  v_next text;
begin
  select m.id, m.status, m.direction into v_msg from public.chat_messages m where m.external_id = p_external_id for update;
  if not found or v_msg.direction <> 'out' then
    return 0;
  end if;
  v_next := app.chat_next_status(v_msg.status, p_status);
  update public.chat_messages m set
    status = v_next,
    status_at = case when v_next is distinct from v_msg.status then p_at else m.status_at end,
    sent_at = case when p_status = 'sent' then coalesce(m.sent_at, p_at) else m.sent_at end,
    delivered_at = case when p_status = 'delivered' then coalesce(m.delivered_at, p_at) else m.delivered_at end,
    read_at = case when p_status = 'read' then coalesce(m.read_at, p_at) else m.read_at end,
    failed_at = case when v_next = 'failed' and p_status = 'failed' then coalesce(m.failed_at, p_at) else m.failed_at end,
    error_code = case when v_next = 'failed' and p_status = 'failed' then left(p_error_code, 64) else m.error_code end,
    error_text = case when v_next = 'failed' and p_status = 'failed' then left(p_error_text, 300) else m.error_text end
  where m.id = v_msg.id;
  return case when v_next is distinct from v_msg.status then 1 else 0 end;
end
$$;

-- Источник сделки по мессенджеру.
create or replace function app.chat_source(p_chat_type text) returns public.source_channel
language sql immutable set search_path = '' as $$
  select case p_chat_type
    when 'whatsapp' then 'whatsapp'
    when 'telegram' then 'telegram'
    when 'instagram' then 'instagram'
    else 'other'
  end::public.source_channel
$$;

-- Новая сделка из переписки: этап «Новая заявка», без ответственного (её видят и берут все менеджеры).
create or replace function app.chat_create_deal(p_contact_id uuid, p_channel_id uuid, p_at timestamptz, p_chat_type text)
returns table (deal_id uuid, deal_number bigint)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_pipeline_id uuid;
  v_stage_id uuid;
  v_id uuid;
  v_number bigint;
begin
  select p.id into v_pipeline_id from public.pipelines p where p.is_default and p.archived_at is null;
  select s.id into v_stage_id from public.pipeline_stages s where s.pipeline_id = v_pipeline_id and s.code = 'new';
  perform set_config('app.stage_source', 'system', true);
  insert into public.deals (contact_id, pipeline_id, stage_id, source_channel, channel_id, first_touch_at)
  values (p_contact_id, v_pipeline_id, v_stage_id, app.chat_source(p_chat_type), p_channel_id, p_at)
  returning id, number into v_id, v_number;
  perform set_config('app.stage_source', '', true);
  return query select v_id, v_number;
end
$$;

-- ── Приём сообщения из вебхука Wazzup ──
-- p_msg собирает и проверяет сервер (lib/wazzup/normalize.ts); здесь — повторная проверка ограничениями таблиц.
-- Результат: {status: inserted|duplicate|edited|deleted|adopted|ignored|unknown_channel, message_id, thread_id, deal_id, …}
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
  if v_deal_id is null and not v_echo and v_type <> 'system' and not v_contact.is_internal then
    select x.deal_id, x.deal_number into v_deal_id, v_deal_number from app.chat_create_deal(v_contact_id, v_channel.id, v_ts, v_chat_type) x;
    v_deal_created := true;
  end if;
  if v_deal_id is not null and v_deal_id is distinct from v_thread.deal_id then
    update public.chat_threads set deal_id = v_deal_id where id = v_thread.id;
  end if;

  -- ── Эхо ответа из CRM, пришедшее раньше, чем сервер записал отправку: «усыновляем» ожидающую строку ──
  -- Отправленное из окна Wazzup — точно не наше. Автор (crmUserId) Wazzup передаёт не всегда (по ключу sidecar —
  -- никогда), поэтому текст сверяем по совпадению, а файл — только при совпадении автора: два файла подряд иначе
  -- можно перепутать местами.
  if v_echo and not coalesce((p_msg ->> 'sent_from_app')::boolean, false) then
    v_author := case when (p_msg ->> 'author_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                     then (p_msg ->> 'author_id')::uuid end;
    select m.id into v_msg_id
    from public.chat_messages m
    -- unknown — отправка «не подтверждена» (таймаут): эхо доказывает, что сообщение всё-таки ушло
    where m.thread_id = v_thread.id and m.origin = 'crm' and m.status in ('pending', 'unknown')
      and m.external_id is null and m.duplicate_of is null and m.created_at > now() - interval '2 minutes'
      and case when v_type = 'text' then m.type = 'text' and m.body = p_msg ->> 'body'
               else m.type = v_type and m.sender_id = v_author end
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
  v_counts := not v_echo and v_type <> 'system';
  update public.chat_threads t set
    last_message_at = greatest(t.last_message_at, v_ts),
    last_message_preview = case when v_ts >= t.last_message_at then left(p_msg ->> 'preview', 200) else t.last_message_preview end,
    last_message_direction = case when v_ts >= t.last_message_at then (case when v_echo then 'out' else 'in' end) else t.last_message_direction end,
    last_inbound_at = case when v_counts then greatest(coalesce(t.last_inbound_at, v_ts), v_ts) else t.last_inbound_at end,
    last_inbound_received_at = case when v_counts then now() else t.last_inbound_received_at end,
    -- самое раннее неотвеченное сообщение (доставка бывает не по порядку); ответ из приложения Wazzup — снимает
    awaiting_reply_since = case
      when v_counts then least(coalesce(t.awaiting_reply_since, v_ts), v_ts)
      when v_echo then null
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

-- ── Статусы доставки из вебхука ──
create or replace function public.svc_apply_chat_statuses(p_items jsonb) returns int
language plpgsql set search_path = '' as $$
declare
  v_item jsonb;
  v_changed int := 0;
begin
  perform set_config('app.actor_kind', 'webhook', true);
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    if coalesce(v_item ->> 'status', '') not in ('sent', 'delivered', 'read', 'failed')
       or v_item ->> 'external_id' is null or v_item ->> 'at' is null then
      continue;
    end if;
    -- та же блокировка, что при финализации отправки: событие не потеряется между транзакциями
    perform pg_advisory_xact_lock(hashtextextended('chat_msg:' || (v_item ->> 'external_id'), 0));
    insert into public.chat_status_events (external_id, status, occurred_at, error_code, error_text)
    values ((v_item ->> 'external_id')::uuid, v_item ->> 'status', (v_item ->> 'at')::timestamptz,
            left(v_item ->> 'error_code', 64), left(v_item ->> 'error_text', 300))
    on conflict (external_id, status) do nothing;
    v_changed := v_changed + app.chat_apply_status((v_item ->> 'external_id')::uuid, v_item ->> 'status', (v_item ->> 'at')::timestamptz,
                                                   v_item ->> 'error_code', v_item ->> 'error_text');
  end loop;
  return v_changed;
end
$$;

-- ── Отправка: шаг 1 — строка «отправляется» ──
-- Повтор с тем же client_msg_id возвращает уже созданную строку и НЕ отправляет второй раз.
create or replace function public.svc_create_outbound_chat_message(
  p_actor uuid,
  p_thread_id uuid,
  p_client_msg_id uuid,
  p_type text,
  p_body text,
  p_preview text,
  p_quoted_external_id uuid,
  p_media jsonb
) returns jsonb
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_existing record;
  v_thread record;
  v_channel record;
  v_msg_id uuid;
  v_claimed boolean := false;
  v_auto_claim boolean;
begin
  perform app.set_actor(p_actor);
  if p_actor is null or p_type not in ('text', 'image', 'video', 'audio', 'document') then
    raise exception 'invalid' using errcode = '22023';
  end if;

  select m.id, m.status into v_existing from public.chat_messages m where m.sender_id = p_actor and m.client_msg_id = p_client_msg_id;
  if found then
    return jsonb_build_object('message_id', v_existing.id, 'existing', true, 'status', v_existing.status);
  end if;

  select t.id, t.channel_id, t.contact_id, t.deal_id, t.chat_type, t.chat_id into v_thread
  from public.chat_threads t where t.id = p_thread_id
  for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  select c.external_id, c.state, c.enabled into v_channel from public.chat_channels c where c.id = v_thread.channel_id;
  if not v_channel.enabled or v_channel.state <> 'active' then
    raise exception 'guard:chat_channel_unavailable' using errcode = 'P0001';
  end if;

  insert into public.chat_messages (
    thread_id, channel_id, contact_id, deal_id, direction, origin, client_msg_id, sender_id, type, body, quoted_external_id,
    media_mime, media_size, media_filename, media_status, storage_path, status, status_at, msg_timestamp
  )
  values (
    v_thread.id, v_thread.channel_id, v_thread.contact_id, v_thread.deal_id, 'out', 'crm', p_client_msg_id, p_actor, p_type,
    p_body, p_quoted_external_id,
    p_media ->> 'mime', (p_media ->> 'size')::bigint, p_media ->> 'filename',
    case when p_media is not null then 'stored' else 'none' end, p_media ->> 'storage_path',
    'pending', now(), now()
  )
  returning id into v_msg_id;

  update public.chat_threads t set
    last_message_at = greatest(t.last_message_at, now()),
    last_message_preview = left(p_preview, 200),
    last_message_direction = 'out'
  where t.id = v_thread.id;

  -- «Кто первым ответил — тот ответственный» (настройка руководителя)
  select s.auto_claim_on_reply into v_auto_claim from public.settings s where s.id;
  if v_thread.deal_id is not null and coalesce(v_auto_claim, false) then
    update public.deals set owner_id = p_actor
    where id = v_thread.deal_id and owner_id is null and status = 'open' and archived_at is null;
    v_claimed := found;
  end if;

  return jsonb_build_object(
    'message_id', v_msg_id,
    'existing', false,
    'status', 'pending',
    'channel_external_id', v_channel.external_id,
    'chat_type', v_thread.chat_type,
    'chat_id', v_thread.chat_id,
    'claimed', v_claimed
  );
end
$$;

-- ── Отправка: шаг 2 — Wazzup принял (messageId) ──
-- Применяет статусы, которые успели прийти раньше. Если эхо этого сообщения уже записано отдельной строкой,
-- наша строка помечается дублем — в переписке остаётся одна копия.
create or replace function public.svc_finalize_outbound_chat_message(p_message_id uuid, p_external_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_msg record;
  v_other record;
  v_ev record;
begin
  perform pg_advisory_xact_lock(hashtextextended('chat_msg:' || p_external_id::text, 0));
  select m.id, m.thread_id, m.external_id into v_msg from public.chat_messages m where m.id = p_message_id and m.origin = 'crm' for update;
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

-- ── Отправка: шаг 2' — не получилось (failed) или неизвестно (unknown: таймаут, без автоповтора) ──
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
  where id = p_message_id and origin = 'crm' and status = 'pending';
end
$$;

-- ── Файлы: взять пачку на скачивание (аренда, чтобы два процесса не качали одно и то же) ──
create or replace function public.svc_claim_chat_media(p_ids uuid[], p_limit int, p_lease_s int)
returns table (message_id uuid, content_uri text, msg_type text, media_filename text, attempts int, channel_id uuid, created_at timestamptz)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
begin
  if p_limit < 1 or p_limit > 50 or p_lease_s < 10 or p_lease_s > 600 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  return query
  with picked as (
    select m.id
    from public.chat_messages m
    where m.media_status = 'pending'
      and m.content_uri is not null
      and (p_ids is null or m.id = any (p_ids))
      and (m.media_next_attempt_at is null or m.media_next_attempt_at <= now())
      and (m.media_locked_until is null or m.media_locked_until < now())
    order by m.created_at
    limit p_limit
    for update skip locked
  )
  update public.chat_messages m set
    media_locked_until = now() + make_interval(secs => p_lease_s),
    media_attempts = m.media_attempts + 1
  from picked
  where m.id = picked.id
  returning m.id, m.content_uri, m.type, m.media_filename, m.media_attempts, m.channel_id, m.created_at;
end
$$;

-- Итог скачивания: stored | retry | too_large | rejected | failed.
create or replace function public.svc_set_chat_media_result(
  p_message_id uuid,
  p_result text,
  p_storage_path text,
  p_mime text,
  p_size bigint,
  p_error text
) returns void
language plpgsql set search_path = '' as $$
declare
  v_msg record;
  v_delay interval;
begin
  select m.id, m.media_attempts, m.created_at into v_msg from public.chat_messages m where m.id = p_message_id and m.media_status = 'pending' for update;
  if not found then
    return;
  end if;
  if p_result = 'stored' then
    update public.chat_messages set media_status = 'stored', storage_path = p_storage_path, media_mime = left(p_mime, 100),
      media_size = p_size, media_locked_until = null, media_next_attempt_at = null, media_error = null
    where id = p_message_id;
  elsif p_result = 'retry' then
    if v_msg.created_at < now() - interval '7 days' then
      update public.chat_messages set media_status = 'expired', media_locked_until = null, media_next_attempt_at = null, media_error = left(p_error, 100)
      where id = p_message_id;
    elsif v_msg.media_attempts >= 8 then
      update public.chat_messages set media_status = 'failed', media_locked_until = null, media_next_attempt_at = null, media_error = left(p_error, 100)
      where id = p_message_id;
    else
      v_delay := case v_msg.media_attempts when 1 then interval '1 minute' when 2 then interval '5 minutes'
                   when 3 then interval '30 minutes' when 4 then interval '2 hours' else interval '6 hours' end;
      update public.chat_messages set media_locked_until = null, media_next_attempt_at = now() + v_delay, media_error = left(p_error, 100)
      where id = p_message_id;
    end if;
  elsif p_result in ('too_large', 'rejected', 'failed') then
    update public.chat_messages set media_status = p_result, media_locked_until = null, media_next_attempt_at = null,
      media_size = coalesce(p_size, media_size), media_error = left(p_error, 100)
    where id = p_message_id;
  else
    raise exception 'invalid' using errcode = '22023';
  end if;
end
$$;

-- ── Геолокация клиента → адрес и точка замера в сделке ──
create or replace function public.svc_apply_chat_location_to_deal(p_actor uuid, p_message_id uuid, p_deal_id uuid) returns bigint
language plpgsql set search_path = '' as $$
declare
  v_msg record;
  v_deal record;
begin
  perform app.set_actor(p_actor);
  select m.id, m.contact_id, m.loc_lat, m.loc_lng, m.body into v_msg from public.chat_messages m where m.id = p_message_id;
  if not found or v_msg.loc_lat is null or v_msg.loc_lng is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  select d.id, d.number, d.contact_id, d.status, d.archived_at into v_deal from public.deals d where d.id = p_deal_id for update;
  if not found or v_deal.contact_id <> v_msg.contact_id then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_deal.status <> 'open' or v_deal.archived_at is not null then
    raise exception 'guard:deal_closed' using errcode = 'P0001';
  end if;

  update public.deals set address_lat = v_msg.loc_lat, address_lng = v_msg.loc_lng where id = v_deal.id;
  -- активный замер получает точку на карте (замерщик откроет её в 2ГИС)
  update public.measurements set lat = v_msg.loc_lat, lng = v_msg.loc_lng where deal_id = v_deal.id and status in ('pending', 'scheduled');
  insert into public.notes (deal_id, kind, body, author_id, meta)
  values (v_deal.id, 'geo', 'Точка замера взята из геолокации клиента в переписке', p_actor,
          jsonb_build_object('lat', v_msg.loc_lat, 'lng', v_msg.loc_lng, 'chat_message_id', v_msg.id));
  return v_deal.number;
end
$$;

-- ── Написать клиенту первым: чат клиента сделки на выбранном канале WhatsApp ──
create or replace function public.svc_start_chat_thread(p_actor uuid, p_deal_id uuid, p_channel_id uuid) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_deal record;
  v_contact record;
  v_channel record;
  v_chat_id text;
  v_thread_id uuid;
begin
  perform app.set_actor(p_actor);
  select d.id, d.contact_id, d.status, d.archived_at into v_deal from public.deals d where d.id = p_deal_id;
  if not found or v_deal.archived_at is not null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  select c.id, c.transport, c.state, c.enabled into v_channel from public.chat_channels c where c.id = p_channel_id;
  if not found or not v_channel.enabled or v_channel.state <> 'active' then
    raise exception 'guard:chat_channel_unavailable' using errcode = 'P0001';
  end if;
  if v_channel.transport not in ('whatsapp', 'wapi') then
    raise exception 'guard:chat_write_first_whatsapp_only' using errcode = 'P0001';
  end if;
  select c.id, c.phone_e164 into v_contact from public.contacts c where c.id = v_deal.contact_id;
  -- WhatsApp: чат — это номер цифрами (сначала — уже известный чат клиента)
  select h.chat_id into v_chat_id from public.contact_handles h where h.contact_id = v_contact.id and h.chat_type = 'whatsapp' order by h.created_at limit 1;
  v_chat_id := coalesce(v_chat_id, ltrim(v_contact.phone_e164, '+'));
  if v_chat_id is null then
    raise exception 'guard:chat_no_recipient' using errcode = 'P0001';
  end if;

  insert into public.contact_handles (contact_id, chat_type, chat_id) values (v_contact.id, 'whatsapp', v_chat_id)
  on conflict (chat_type, chat_id) do nothing;
  insert into public.chat_threads as t (channel_id, contact_id, chat_type, chat_id, deal_id, last_message_at)
  values (p_channel_id, v_contact.id, 'whatsapp', v_chat_id, case when v_deal.status = 'open' then v_deal.id end, now())
  on conflict (channel_id, chat_type, chat_id) do update
    set deal_id = case when v_deal.status = 'open' then v_deal.id else t.deal_id end
  returning t.id into v_thread_id;
  return v_thread_id;
end
$$;

-- ── Каналы: синхронизация списка из Wazzup ──
-- p_full = true: каналы, которых больше нет в Wazzup, помечаются removed и выключаются (строки не удаляются).
create or replace function public.svc_upsert_chat_channels(p_rows jsonb, p_full boolean) returns int
language plpgsql set search_path = '' as $$
declare
  v_row jsonb;
  v_count int := 0;
begin
  perform set_config('app.actor_kind', 'system', true);
  if jsonb_typeof(p_rows) <> 'array' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    insert into public.chat_channels as c (external_id, transport, plain_id, label, state, last_synced_at, is_default_outbound)
    values (
      (v_row ->> 'external_id')::uuid, v_row ->> 'transport', left(v_row ->> 'plain_id', 100),
      left(coalesce(nullif(v_row ->> 'label', ''), v_row ->> 'transport'), 60), v_row ->> 'state', now(),
      not exists (select 1 from public.chat_channels x where x.is_default_outbound) and v_row ->> 'transport' in ('whatsapp', 'wapi')
    )
    on conflict (external_id) do update set
      transport = excluded.transport,
      plain_id = excluded.plain_id,
      state = excluded.state,
      last_synced_at = now()
    where (c.transport, c.plain_id, c.state) is distinct from (excluded.transport, excluded.plain_id, excluded.state)
       or c.last_synced_at is null or c.last_synced_at < now() - interval '1 minute';
    v_count := v_count + 1;
  end loop;
  if p_full then
    update public.chat_channels c set state = 'removed', enabled = false, is_default_outbound = false
    where c.state <> 'removed'
      and not exists (select 1 from jsonb_array_elements(p_rows) r where (r.value ->> 'external_id')::uuid = c.external_id);
  end if;
  return v_count;
end
$$;

-- Состояние канала из вебхука channelsUpdates. 0 — канал CRM не знает.
create or replace function public.svc_set_chat_channel_state(p_external_id uuid, p_state text) returns int
language plpgsql set search_path = '' as $$
declare
  v_count int;
begin
  perform set_config('app.actor_kind', 'webhook', true);
  if p_state !~ '^[A-Za-z]{1,40}$' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  update public.chat_channels set state = p_state where external_id = p_external_id and state is distinct from p_state;
  get diagnostics v_count = row_count;
  return case when v_count > 0 or exists (select 1 from public.chat_channels c where c.external_id = p_external_id) then 1 else 0 end;
end
$$;

-- ── Очередь сбоев вебхука ──
create or replace function public.svc_record_chat_webhook_failure(
  p_sha text,
  p_kind text,
  p_channel_external_id uuid,
  p_payload jsonb,
  p_reason text,
  p_error_code text
) returns void
language plpgsql set search_path = '' as $$
begin
  insert into public.chat_webhook_failures as f (change_sha256, kind, channel_external_id, payload, reason, error_code)
  values (p_sha, left(p_kind, 64), p_channel_external_id, p_payload, p_reason, left(p_error_code, 64))
  on conflict (change_sha256) do update set
    attempts = f.attempts + 1,
    last_seen_at = now(),
    reason = excluded.reason,
    error_code = excluded.error_code,
    -- то же событие пришло снова и снова не обработалось — возвращаем в очередь
    resolved_at = null,
    resolved_by = null,
    resolution = null;
end
$$;

-- Повторная доставка обработалась — сбой снимается сам (без ложных тревог).
create or replace function public.svc_autoresolve_chat_webhook_failures(p_shas text[]) returns int
language plpgsql set search_path = '' as $$
declare
  v_count int;
begin
  update public.chat_webhook_failures set resolved_at = now(), resolution = 'replayed'
  where change_sha256 = any (p_shas) and resolved_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

create or replace function public.svc_resolve_chat_webhook_failure(p_actor uuid, p_id bigint, p_resolution text) returns void
language plpgsql set search_path = '' as $$
begin
  perform app.set_actor(p_actor);
  if p_resolution not in ('replayed', 'dismissed') then
    raise exception 'invalid' using errcode = '22023';
  end if;
  update public.chat_webhook_failures set resolved_at = now(), resolved_by = p_actor, resolution = p_resolution
  where id = p_id and resolved_at is null;
  -- уже снято (например, повтор сам закрыл запись) — не ошибка
  if not found and not exists (select 1 from public.chat_webhook_failures f where f.id = p_id) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
end
$$;

-- Сотрудник открыл чат: момент прочтения — по часам базы (теми же, что отмечают получение сообщения).
create or replace function public.svc_mark_chat_thread_read(p_user uuid, p_thread_id uuid) returns void
language sql set search_path = '' as $$
  insert into public.chat_thread_reads (thread_id, user_id, last_read_at)
  values (p_thread_id, p_user, now())
  on conflict (user_id, thread_id) do update set last_read_at = now();
$$;

-- ── Права: только сервер ──
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.svc_ingest_chat_message(jsonb)',
    'public.svc_apply_chat_statuses(jsonb)',
    'public.svc_create_outbound_chat_message(uuid, uuid, uuid, text, text, text, uuid, jsonb)',
    'public.svc_finalize_outbound_chat_message(uuid, uuid)',
    'public.svc_fail_outbound_chat_message(uuid, text, text, text)',
    'public.svc_claim_chat_media(uuid[], int, int)',
    'public.svc_set_chat_media_result(uuid, text, text, text, bigint, text)',
    'public.svc_apply_chat_location_to_deal(uuid, uuid, uuid)',
    'public.svc_start_chat_thread(uuid, uuid, uuid)',
    'public.svc_upsert_chat_channels(jsonb, boolean)',
    'public.svc_set_chat_channel_state(uuid, text)',
    'public.svc_record_chat_webhook_failure(text, text, uuid, jsonb, text, text)',
    'public.svc_autoresolve_chat_webhook_failures(text[])',
    'public.svc_resolve_chat_webhook_failure(uuid, bigint, text)',
    'public.svc_mark_chat_thread_read(uuid, uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$$;
