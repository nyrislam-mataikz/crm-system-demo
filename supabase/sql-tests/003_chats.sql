-- Тесты переписки (Wazzup): каналы, приём сообщений (клиент, чат, сделка, дубли, правка, удаление), эхо ответов
-- из приложения Wazzup, отправка (повтор, эхо раньше записи, автоназначение), статусы, файлы, геолокация, права.
-- Используются данные 001/002: сотрудники a1/b1/c1 и клиент +77011234567 с открытыми сделками.

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"webhook"}', false);
end $$;

create temp table w (k text primary key, v uuid, n bigint);
grant all on w to service_role, authenticated;

-- ── каналы из Wazzup ──
do $$
begin
  assert public.svc_upsert_chat_channels('[
    {"external_id":"aaaaaaaa-0000-4000-8000-000000000001","transport":"whatsapp","plain_id":"77000000001","label":"WhatsApp 77000000001","state":"active"},
    {"external_id":"aaaaaaaa-0000-4000-8000-000000000002","transport":"tgapi","plain_id":"demodoors","label":"Telegram demodoors","state":"active"},
    {"external_id":"aaaaaaaa-0000-4000-8000-000000000003","transport":"instagram","plain_id":"demo.doors","state":"active"}
  ]', true) = 3, 'три канала';
  assert (select is_default_outbound from public.chat_channels where external_id = 'aaaaaaaa-0000-4000-8000-000000000001'), 'первый WhatsApp — основной';
  assert (select count(*) from public.chat_channels where is_default_outbound) = 1, 'основной один';
end $$;

-- ── неизвестный канал, группа ──
do $$
declare r jsonb;
begin
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000001","channel_external_id":"cccccccc-0000-4000-8000-000000000009",
    "chat_type":"whatsapp","chat_id":"77019998877","ts":"2026-10-21T08:00:00Z","type":"text","body":"x","preview":"x"}');
  assert r ->> 'status' = 'unknown_channel', 'неизвестный канал';
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000002","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsgroup","chat_id":"120363000000000000","ts":"2026-10-21T08:00:00Z","type":"text","body":"x","preview":"x"}');
  assert r ->> 'status' = 'ignored', 'группа — не заявка';
  assert not exists (select 1 from public.contacts where phone_e164 = '+77019998877'), 'ничего не создано';
end $$;

-- ── клиент уже есть в базе (по телефону) → та же карточка и его открытая сделка ──
do $$
declare
  r jsonb;
  v_contact uuid := (select id from public.contacts where phone_e164 = '+77011234567');
  v_deals_before int := (select count(*) from public.deals);
begin
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000010","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77011234567","ts":"2026-10-21T08:01:00Z","type":"text",
    "body":"Здравствуйте, сколько стоит скрытая дверь?","preview":"Здравствуйте, сколько стоит скрытая дверь?","contact":{"name":"Aigerim"}}');
  assert r ->> 'status' = 'inserted', 'сообщение принято';
  assert (r ->> 'contact_id')::uuid = v_contact, 'клиент найден по телефону';
  assert not (r ->> 'deal_created')::boolean and (select count(*) from public.deals) = v_deals_before, 'новая сделка не создаётся';
  assert (select full_name from public.contacts where id = v_contact) = 'Айгерим', 'имя от менеджера не перезаписано';
  assert (select messenger_name from public.contacts where id = v_contact) = 'Aigerim', 'имя в мессенджере сохранено';
  assert exists (select 1 from public.contact_handles where contact_id = v_contact and chat_type = 'whatsapp' and chat_id = '77011234567'), 'чат клиента запомнен';
end $$;

-- ── новый клиент → клиент + сделка «Новая заявка» без ответственного ──
do $$
declare
  r jsonb;
  d record;
  t record;
begin
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000020","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T08:05:00Z","type":"text","body":"Хочу узнать цену",
    "preview":"Хочу узнать цену","contact":{"name":"Дамир"}}');
  assert r ->> 'status' = 'inserted' and (r ->> 'deal_created')::boolean, 'новая сделка';
  select dd.*, s.code as stage_code into d from public.deals dd join public.pipeline_stages s on s.id = dd.stage_id where dd.id = (r ->> 'deal_id')::uuid;
  assert d.stage_code = 'new' and d.owner_id is null and d.source_channel = 'whatsapp', 'этап, ответственный, источник';
  assert d.channel_id = (select id from public.chat_channels where external_id = 'aaaaaaaa-0000-4000-8000-000000000001'), 'канал заявки';
  assert (select full_name || '|' || phone_e164 from public.contacts where id = d.contact_id) = 'Дамир|+77051112233', 'клиент';
  assert (select source from public.deal_stage_history where deal_id = d.id) = 'system', 'создана автоматикой';
  select * into t from public.chat_threads where id = (r ->> 'thread_id')::uuid;
  assert t.deal_id = d.id and t.awaiting_reply_since = timestamptz '2026-10-21T08:05:00Z' and t.last_inbound_received_at is not null, 'чат: ждёт ответа';
  insert into w values ('deal_new', d.id, d.number), ('thread_new', t.id, null), ('contact_new', d.contact_id, null);

  -- повтор той же доставки
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000020","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T08:05:00Z","type":"text","body":"Хочу узнать цену","preview":"x"}');
  assert r ->> 'status' = 'duplicate', 'дубль отсечён';

  -- клиент отредактировал, затем удалил сообщение
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000020","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T08:05:00Z","type":"text","body":"Хочу узнать цену на 3 двери",
    "is_edited":true,"preview":"x"}');
  assert r ->> 'status' = 'edited', 'правка';
  assert (select body || ' → ' || edited_body from public.chat_messages where external_id = 'bbbbbbbb-0000-4000-8000-000000000020')
         = 'Хочу узнать цену → Хочу узнать цену на 3 двери', 'исходный текст сохранён';
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000020","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T08:05:00Z","type":"text","is_deleted":true,"preview":"x"}');
  assert r ->> 'status' = 'deleted' and (select deleted_at is not null from public.chat_messages where external_id = 'bbbbbbbb-0000-4000-8000-000000000020'), 'удаление';

  -- фото — ждёт скачивания
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000021","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T08:04:00Z","type":"image","preview":"📷 Фото",
    "content_uri":"https://store.wazzup24.com/0123456789abcdef/?filename=photo.jpg","filename":"photo.jpg"}');
  assert (r ->> 'media_pending')::boolean and (r ->> 'deal_id')::uuid = (select v from w where k = 'deal_new'), 'та же сделка, файл ждёт';
  assert (select last_message_preview from public.chat_threads where id = (select v from w where k = 'thread_new')) = 'Хочу узнать цену',
    'более раннее сообщение не перебивает превью';
  assert (select awaiting_reply_since from public.chat_threads where id = (select v from w where k = 'thread_new')) = timestamptz '2026-10-21T08:04:00Z',
    'ждёт ответа — с самого раннего';
  insert into w values ('media_msg', (r ->> 'message_id')::uuid, null);
end $$;

-- ── Telegram: телефон и имя пользователя из Wazzup ──
do $$
declare r jsonb;
begin
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000030","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000002",
    "chat_type":"telegram","chat_id":"551234567","ts":"2026-10-21T08:10:00Z","type":"text","body":"Привет","preview":"Привет",
    "contact":{"name":"Сауле","username":"saule_home","phone":"+77071234567"}}');
  assert (r ->> 'deal_created')::boolean, 'сделка из Telegram';
  assert (select source_channel from public.deals where id = (r ->> 'deal_id')::uuid) = 'telegram', 'источник Telegram';
  assert (select phone_e164 from public.contacts where id = (r ->> 'contact_id')::uuid) = '+77071234567', 'телефон из Telegram';
  assert (select username from public.contact_handles where chat_type = 'telegram' and chat_id = '551234567') = 'saule_home', 'username';
end $$;

-- ── ответ сотрудника из приложения Wazzup (эхо) ──
do $$
declare r jsonb;
begin
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000040","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T08:06:00Z","type":"text","body":"Добрый день! Сейчас посчитаем.",
    "is_echo":true,"author_name":"Rauan","status":"sent","preview":"Добрый день! Сейчас посчитаем."}');
  assert r ->> 'status' = 'inserted', 'эхо принято';
  assert (select origin || '|' || direction || '|' || status || '|' || author_name from public.chat_messages where id = (r ->> 'message_id')::uuid)
         = 'app_echo|out|sent|Rauan', 'ответ из приложения';
  assert (select awaiting_reply_since is null and last_outbound_at is not null from public.chat_threads where id = (select v from w where k = 'thread_new')),
    'ответ из приложения снимает «ждёт ответа»';
end $$;

-- ── отправка из CRM: повтор, автоназначение, статусы до записи messageId ──
do $$
declare
  r jsonb;
  r2 jsonb;
  m record;
  v_thread uuid := (select v from w where k = 'thread_new');
  v_deal uuid := (select v from w where k = 'deal_new');
begin
  r := public.svc_create_outbound_chat_message('00000000-0000-0000-0000-0000000000b1', v_thread, 'dddddddd-0000-4000-8000-000000000001',
    'text', 'Дверь от 150 000 ₸', 'Дверь от 150 000 ₸', null, null);
  assert not (r ->> 'existing')::boolean and r ->> 'chat_id' = '77051112233' and r ->> 'chat_type' = 'whatsapp', 'получатель';
  assert r ->> 'channel_external_id' = 'aaaaaaaa-0000-4000-8000-000000000001' and (r ->> 'claimed')::boolean, 'канал чата; первый ответивший — ответственный';
  assert (select owner_id from public.deals where id = v_deal) = '00000000-0000-0000-0000-0000000000b1', 'ответственный — b1';

  r2 := public.svc_create_outbound_chat_message('00000000-0000-0000-0000-0000000000b1', v_thread, 'dddddddd-0000-4000-8000-000000000001',
    'text', 'Дверь от 150 000 ₸', 'x', null, null);
  assert (r2 ->> 'existing')::boolean and r2 ->> 'message_id' = r ->> 'message_id', 'повтор не создаёт второе сообщение';

  -- статус «доставлено» пришёл раньше, чем сервер записал messageId
  assert public.svc_apply_chat_statuses('[{"external_id":"eeeeeeee-0000-4000-8000-000000000001","status":"delivered","at":"2026-10-21T09:00:02Z"}]') = 0,
    'сообщения с таким id ещё нет';
  perform public.svc_finalize_outbound_chat_message((r ->> 'message_id')::uuid, 'eeeeeeee-0000-4000-8000-000000000001');
  select * into m from public.chat_messages where id = (r ->> 'message_id')::uuid;
  assert m.status = 'delivered' and m.delivered_at = timestamptz '2026-10-21T09:00:02Z', 'ранний статус применён';
  assert public.svc_apply_chat_statuses('[{"external_id":"eeeeeeee-0000-4000-8000-000000000001","status":"read","at":"2026-10-21T09:01:00Z"},
    {"external_id":"eeeeeeee-0000-4000-8000-000000000001","status":"failed","at":"2026-10-21T09:02:00Z","error_code":"BAD_CONTACT"}]') = 1,
    'прочитано; опоздавшая ошибка не откатывает';
  assert (select status from public.chat_messages where id = (r ->> 'message_id')::uuid) = 'read', 'итог — прочитано';
end $$;

-- ── эхо ответа из CRM пришло раньше, чем сервер записал отправку ──
do $$
declare
  r jsonb;
  e jsonb;
  v_thread uuid := (select v from w where k = 'thread_new');
begin
  r := public.svc_create_outbound_chat_message('00000000-0000-0000-0000-0000000000b1', v_thread, 'dddddddd-0000-4000-8000-000000000002',
    'text', 'Пришлите размеры проёма', 'Пришлите размеры проёма', null, null);
  e := public.svc_ingest_chat_message('{"external_id":"eeeeeeee-0000-4000-8000-000000000002","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T09:05:00Z","type":"text","body":"Пришлите размеры проёма",
    "is_echo":true,"author_id":"00000000-0000-0000-0000-0000000000b1","status":"sent","preview":"x"}');
  assert e ->> 'status' = 'adopted' and e ->> 'message_id' = r ->> 'message_id', 'эхо привязалось к отправке из CRM';
  perform public.svc_finalize_outbound_chat_message((r ->> 'message_id')::uuid, 'eeeeeeee-0000-4000-8000-000000000002');
  assert (select count(*) from public.chat_messages where body = 'Пришлите размеры проёма') = 1, 'одна копия в переписке';

  -- эхо без автора (по ключу sidecar Wazzup не передаёт сотрудника): текст совпал — это наша отправка
  r := public.svc_create_outbound_chat_message('00000000-0000-0000-0000-0000000000b1', v_thread, 'dddddddd-0000-4000-8000-000000000003',
    'text', 'Ещё вопрос', 'Ещё вопрос', null, null);
  e := public.svc_ingest_chat_message('{"external_id":"eeeeeeee-0000-4000-8000-000000000003","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T09:06:00Z","type":"text","body":"Ещё вопрос","is_echo":true,"status":"sent","preview":"x"}');
  assert e ->> 'status' = 'adopted' and e ->> 'message_id' = r ->> 'message_id', 'эхо без автора привязалось по тексту';
  assert (select status from public.chat_messages where id = (r ->> 'message_id')::uuid) = 'sent', 'статус из эха применён';

  -- тот же текст, отправленный из окна Wazzup, — другое сообщение
  r := public.svc_create_outbound_chat_message('00000000-0000-0000-0000-0000000000b1', v_thread, 'dddddddd-0000-4000-8000-000000000004',
    'text', 'Размеры получили', 'Размеры получили', null, null);
  e := public.svc_ingest_chat_message('{"external_id":"eeeeeeee-0000-4000-8000-000000000004","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T09:06:30Z","type":"text","body":"Размеры получили","is_echo":true,
    "sent_from_app":true,"author_name":"Rauan","status":"sent","preview":"x"}');
  assert e ->> 'status' = 'inserted', 'сообщение из окна Wazzup — не наше';
  perform public.svc_finalize_outbound_chat_message((r ->> 'message_id')::uuid, 'eeeeeeee-0000-4000-8000-000000000005');
  assert (select duplicate_of is null and external_id = 'eeeeeeee-0000-4000-8000-000000000005' from public.chat_messages where id = (r ->> 'message_id')::uuid),
    'наша отправка подтверждена своим id';

  -- файл без автора не угадываем: эхо записано отдельно → подтверждение отправки делает нашу строку дублем
  r := public.svc_create_outbound_chat_message('00000000-0000-0000-0000-0000000000b1', v_thread, 'dddddddd-0000-4000-8000-000000000006',
    'image', null, '📷 Фото', null,
    '{"storage_path":"chat/aaaaaaaa-0000-4000-8000-000000000001/2026/10/ffffffff-0000-4000-8000-000000000006.jpg","mime":"image/jpeg","size":1000}');
  e := public.svc_ingest_chat_message('{"external_id":"eeeeeeee-0000-4000-8000-000000000006","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T09:07:00Z","type":"image","is_echo":true,"status":"sent",
    "content_uri":"https://store.wazzup24.com/abc/?filename=a.jpg","preview":"x"}');
  assert e ->> 'status' = 'inserted', 'эхо файла без автора — отдельной строкой';
  perform public.svc_finalize_outbound_chat_message((r ->> 'message_id')::uuid, 'eeeeeeee-0000-4000-8000-000000000006');
  assert (select duplicate_of = (e ->> 'message_id')::uuid from public.chat_messages where id = (r ->> 'message_id')::uuid), 'наша строка — дубль эха';

  -- канал отключился в Wazzup → отправка недоступна
  assert public.svc_set_chat_channel_state('aaaaaaaa-0000-4000-8000-000000000001', 'phoneUnavailable') = 1, 'состояние канала';
  begin
    perform public.svc_create_outbound_chat_message('00000000-0000-0000-0000-0000000000b1', v_thread, gen_random_uuid(), 'text', 'x', 'x', null, null);
    raise exception 'с недоступного канала отправлять нельзя';
  exception when raise_exception then
    if sqlerrm <> 'guard:chat_channel_unavailable' then raise; end if;
  end;
  perform public.svc_set_chat_channel_state('aaaaaaaa-0000-4000-8000-000000000001', 'active');
  r := public.svc_create_outbound_chat_message('00000000-0000-0000-0000-0000000000b1', v_thread, gen_random_uuid(), 'text', 'таймаут', 'x', null, null);
  perform public.svc_fail_outbound_chat_message((r ->> 'message_id')::uuid, 'unknown', null, 'timeout');
  assert (select status from public.chat_messages where id = (r ->> 'message_id')::uuid) = 'unknown', 'таймаут — «не подтверждено»';
  -- эхо доказывает, что сообщение всё-таки ушло
  e := public.svc_ingest_chat_message('{"external_id":"eeeeeeee-0000-4000-8000-000000000007","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T09:08:00Z","type":"text","body":"таймаут","is_echo":true,"status":"delivered","preview":"x"}');
  assert e ->> 'status' = 'adopted' and (select status from public.chat_messages where id = (r ->> 'message_id')::uuid) = 'delivered',
    '«не подтверждено» → доставлено';
end $$;

-- ── написать первым: только WhatsApp ──
do $$
declare
  v_deal uuid := (select id from public.deals where contact_id = (select id from public.contacts where phone_e164 = '+77011234567') and status = 'open' limit 1);
  v_thread uuid;
begin
  v_thread := public.svc_start_chat_thread('00000000-0000-0000-0000-0000000000b1', v_deal, (select id from public.chat_channels where transport = 'whatsapp'));
  assert (select chat_id from public.chat_threads where id = v_thread) = '77011234567', 'чат WhatsApp по номеру клиента';
  begin
    perform public.svc_start_chat_thread('00000000-0000-0000-0000-0000000000b1', v_deal, (select id from public.chat_channels where transport = 'tgapi'));
    raise exception 'первым — только в WhatsApp';
  exception when raise_exception then
    if sqlerrm <> 'guard:chat_write_first_whatsapp_only' then raise; end if;
  end;
end $$;

-- ── неизменяемость ──
do $$
begin
  begin
    update public.chat_messages set body = 'подмена' where external_id = 'bbbbbbbb-0000-4000-8000-000000000010';
    raise exception 'текст сообщения менять нельзя';
  exception when raise_exception then
    if sqlerrm <> 'append_only' then raise; end if;
  end;
  begin
    delete from public.chat_messages where external_id = 'bbbbbbbb-0000-4000-8000-000000000010';
    raise exception 'сообщения не удаляются';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.chat_status_events set status = 'read';
    raise exception 'журнал статусов — только добавление';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── файлы: аренда, повтор, результат ──
do $$
declare
  r record;
  v_msg uuid := (select v from w where k = 'media_msg');
  n int;
begin
  select count(*) into n from public.svc_claim_chat_media(array[v_msg], 10, 60);
  assert n = 1, 'файл взят в работу';
  select count(*) into n from public.svc_claim_chat_media(array[v_msg], 10, 60);
  assert n = 0, 'взятый файл второй процесс не берёт';
  perform public.svc_set_chat_media_result(v_msg, 'retry', null, null, null, 'http_502');
  update public.chat_messages set media_next_attempt_at = now() - interval '1 second' where id = v_msg;
  select * into r from public.svc_claim_chat_media(null, 10, 60) where message_id = v_msg;
  assert r.attempts = 2 and r.content_uri like 'https://store.wazzup24.com/%', 'вторая попытка';
  perform public.svc_set_chat_media_result(v_msg, 'stored',
    'chat/' || (select channel_id from public.chat_messages where id = v_msg) || '/2026/10/0b6c2d1e-2f0a-4c7e-9d6a-1c2b3a4d5e6f.jpg', 'image/jpeg', 2048, null);
  assert (select media_status = 'stored' and media_size = 2048 from public.chat_messages where id = v_msg), 'файл сохранён';
end $$;

-- ── геолокация → точка замера ──
do $$
declare
  r jsonb;
  d record;
begin
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000050","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-21T10:00:00Z","type":"geo","body":"42.3417123, 69.5901456",
    "location":{"lat":42.3417123,"lng":69.5901456},"preview":"📍 Геолокация"}');
  perform public.svc_apply_chat_location_to_deal('00000000-0000-0000-0000-0000000000b1', (r ->> 'message_id')::uuid, (select v from w where k = 'deal_new'));
  select * into d from public.deals where id = (select v from w where k = 'deal_new');
  assert d.address_lat = 42.341712 and d.address_lng = 69.590146, 'координаты (6 знаков)';
  assert exists (select 1 from public.notes where deal_id = d.id and kind = 'geo'), 'заметка в ленте';
end $$;

-- ── очередь сбоев, синхронизация каналов ──
do $$
declare v_id bigint;
begin
  perform public.svc_record_chat_webhook_failure(repeat('a', 64), 'messages', 'cccccccc-0000-4000-8000-000000000009', '{"x":1}', 'unknown_channel', null);
  perform public.svc_record_chat_webhook_failure(repeat('a', 64), 'messages', 'cccccccc-0000-4000-8000-000000000009', '{"x":1}', 'unknown_channel', null);
  select id into v_id from public.chat_webhook_failures where change_sha256 = repeat('a', 64);
  assert (select attempts from public.chat_webhook_failures where id = v_id) = 2, 'повтор того же события — счётчик';
  assert public.svc_autoresolve_chat_webhook_failures(array[repeat('a', 64)]) = 1, 'повтор обработался — сбой снят';
  perform public.svc_resolve_chat_webhook_failure('00000000-0000-0000-0000-0000000000a1', v_id, 'dismissed');

  perform public.svc_upsert_chat_channels('[{"external_id":"aaaaaaaa-0000-4000-8000-000000000001","transport":"whatsapp","plain_id":"77000000001","state":"active"},
    {"external_id":"aaaaaaaa-0000-4000-8000-000000000002","transport":"tgapi","plain_id":"demodoors","state":"active"}]', true);
  assert (select state || '|' || enabled from public.chat_channels where external_id = 'aaaaaaaa-0000-4000-8000-000000000003') = 'removed|false',
    'пропавший канал выключен';
end $$;

-- ── «непрочитано» — по времени получения сервером ──
do $$ begin
  perform public.svc_mark_chat_thread_read('00000000-0000-0000-0000-0000000000b1', (select v from w where k = 'thread_new'));
end $$;
do $$
declare r jsonb;
begin
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000060","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77051112233","ts":"2026-10-01T08:00:00Z","type":"text","body":"Опоздавшее","preview":"Опоздавшее"}');
  assert r ->> 'status' = 'inserted', 'опоздавшее сообщение принято';
end $$;

do $$ begin perform set_config('request.headers', '', false); end $$;
reset role;

-- ── права чтения ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.chat_threads) >= 3, 'менеджер видит чаты';
  assert (select count(*) from public.chat_messages) >= 8, 'менеджер видит сообщения';
  assert (select unread from public.chat_thread_list where id = (select v from w where k = 'thread_new')),
    'опоздавшее сообщение — непрочитанное, хотя по времени отправки оно старше прочтения';
  begin
    perform 1 from public.chat_webhook_failures;
    raise exception 'очередь сбоев — только сервер';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.svc_ingest_chat_message('{}');
    raise exception 'менеджер не вызывает приём вебхука';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.chat_threads) = 0, 'замерщик не видит чатов';
  assert (select count(*) from public.chat_messages) = 0, 'замерщик не видит переписку';
  assert (select count(*) from public.chat_thread_list) = 0, 'список чатов пуст';
end $$;
reset role;

set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.chat_messages) = 0, 'руководитель без MFA не видит переписку';
end $$;
reset role;

select 'chats: ok' as result;
