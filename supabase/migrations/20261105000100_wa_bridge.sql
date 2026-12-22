-- WhatsApp напрямую (мост wa-bridge на Baileys) рядом с Wazzup.
-- 1) Канал может быть не только от Wazzup: provider = 'baileys'. Существующий канал WhatsApp Wazzup с тем же номером
--    «усыновляется» (меняется только provider и внешний id) — все чаты, сообщения и сделки остаются на своих местах.
-- 2) Приём сообщений: история переписки при подключении не создаёт заявок и «непрочитано»; эхо своих отправок
--    через мост узнаётся без автора; удаление неизвестного сообщения — не событие.
-- 3) Синхронизация каналов Wazzup не трогает прямое подключение.

alter table public.chat_channels drop constraint chat_channels_provider_check;
alter table public.chat_channels add constraint chat_channels_provider_check check (provider in ('wazzup', 'baileys'));

-- ── Канал прямого подключения: по номеру телефона ──
-- Результат: {channel_id, adopted, created}. adopted — это был канал Wazzup с тем же номером.
create or replace function public.svc_adopt_wa_channel(p_external_id uuid, p_plain_id text, p_state text, p_label text) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_id uuid;
  v_created boolean := false;
  v_adopted boolean := false;
begin
  perform set_config('app.actor_kind', 'webhook', true);
  if p_external_id is null or p_plain_id !~ '^[1-9][0-9]{5,19}$' or p_state !~ '^[A-Za-z]{1,40}$' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('chat_channel:' || p_plain_id, 0));

  select c.id into v_id from public.chat_channels c where c.external_id = p_external_id;
  if v_id is not null then
    update public.chat_channels set state = p_state, plain_id = p_plain_id, last_synced_at = now()
    where id = v_id and (state, plain_id) is distinct from (p_state, p_plain_id);
    update public.chat_channels set last_synced_at = now() where id = v_id and last_synced_at < now() - interval '1 minute';
  else
    -- тот же номер уже есть как канал Wazzup (или прежнее прямое подключение): переводим его на мост
    select c.id into v_id from public.chat_channels c
    where c.transport = 'whatsapp' and c.plain_id = p_plain_id
    order by (c.state <> 'removed') desc, c.enabled desc, c.created_at
    limit 1;
    if v_id is not null then
      update public.chat_channels set provider = 'baileys', external_id = p_external_id, state = p_state, enabled = true, last_synced_at = now()
      where id = v_id;
      v_adopted := true;
    else
      insert into public.chat_channels (provider, external_id, transport, plain_id, label, state, last_synced_at, is_default_outbound)
      values ('baileys', p_external_id, 'whatsapp', p_plain_id, left(coalesce(nullif(p_label, ''), 'WhatsApp ' || p_plain_id), 60), p_state, now(),
              not exists (select 1 from public.chat_channels x where x.is_default_outbound))
      returning id into v_id;
      v_created := true;
    end if;
  end if;
  return jsonb_build_object('channel_id', v_id, 'adopted', v_adopted, 'created', v_created);
end
$$;

-- ── Приём сообщения (Wazzup или прямое подключение WhatsApp) ──
-- p_msg собирает и проверяет сервер (lib/wazzup/normalize.ts, lib/wa/normalize.ts); здесь — повторная проверка ограничениями таблиц.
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
  -- история переписки при подключении WhatsApp: ни новых заявок, ни «ждёт ответа», ни «непрочитано»
  v_history boolean := coalesce((p_msg ->> 'history')::boolean, false);
  -- эхо сообщения, отправленного из CRM через мост (автор известен мосту, не Wazzup)
  v_own boolean := coalesce((p_msg ->> 'own')::boolean, false);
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
  select c.external_id, c.state, c.enabled, c.provider into v_channel from public.chat_channels c where c.id = v_thread.channel_id;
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
    'provider', v_channel.provider,
    'chat_type', v_thread.chat_type,
    'chat_id', v_thread.chat_id,
    'claimed', v_claimed
  );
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
    -- номер уже подключён к CRM напрямую: канал Wazzup с тем же номером не заводим (иначе каждое сообщение было бы дважды)
    if exists (select 1 from public.chat_channels x where x.provider <> 'wazzup' and x.transport = 'whatsapp'
               and x.plain_id = left(v_row ->> 'plain_id', 100) and (v_row ->> 'transport') in ('whatsapp', 'wapi')) then
      continue;
    end if;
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
    where c.state <> 'removed' and c.provider = 'wazzup'
      and not exists (select 1 from jsonb_array_elements(p_rows) r where (r.value ->> 'external_id')::uuid = c.external_id);
  end if;
  return v_count;
end
$$;


-- ── Права: только сервер ──
revoke all on function public.svc_adopt_wa_channel(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.svc_adopt_wa_channel(uuid, text, text, text) to service_role;
