-- История WhatsApp при подключении моста не задваивает переписку, пришедшую раньше через Wazzup
-- (у Wazzup и WhatsApp разные id одного и того же сообщения): совпадающее по чату, направлению, виду, времени
-- и тексту сообщение считается повтором.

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


