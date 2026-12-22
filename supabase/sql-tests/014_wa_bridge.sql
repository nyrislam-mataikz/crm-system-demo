-- WhatsApp напрямую (мост): канал Wazzup с тем же номером переводится на мост без потери чатов и сделок;
-- история переписки не создаёт заявок и «непрочитано»; эхо своей отправки узнаётся без автора;
-- синхронизация каналов Wazzup не задваивает номер и не выключает прямое подключение.
-- Используются сотрудники из 001; каналы и чаты других тестов не трогаются (ими пользуется проверка гонок).

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"webhook"}', false);
end $$;

create temp table wb (k text primary key, v uuid, n bigint);
grant all on wb to service_role, authenticated;

-- ── усыновление канала: свой канал Wazzup с чатом (данные других тестов не трогаем) ──
do $$
declare
  r jsonb;
  v_old uuid;
  v_threads int;
  v_msgs int := (select count(*) from public.chat_messages);
begin
  perform public.svc_upsert_chat_channels('[{"external_id":"a2a2a2a2-0000-4000-8000-000000000001","transport":"whatsapp","plain_id":"77000090918","label":"WhatsApp второй","state":"active"}]', false);
  v_old := (select id from public.chat_channels where external_id = 'a2a2a2a2-0000-4000-8000-000000000001');
  assert v_old is not null, 'канал Wazzup создан';
  -- на нём уже есть переписка и заявка
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000000","channel_external_id":"a2a2a2a2-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990022","ts":"2026-10-20T08:00:00Z","type":"text","body":"Привет","preview":"Привет","contact":{"phone":"+77079990022"}}');
  assert r ->> 'status' = 'inserted' and (r ->> 'deal_created')::boolean, 'чат и заявка на канале Wazzup';
  v_threads := (select count(*) from public.chat_threads where channel_id = v_old);
  v_msgs := (select count(*) from public.chat_messages);

  r := public.svc_adopt_wa_channel('d1d1d1d1-0000-4000-8000-000000000001', '77000090918', 'active', 'WhatsApp DEMO');
  assert (r ->> 'adopted')::boolean and not (r ->> 'created')::boolean, 'канал Wazzup переведён на мост: ' || r::text;
  assert (r ->> 'channel_id')::uuid = v_old, 'тот же канал (чаты и сделки остаются)';
  assert (select provider || '|' || external_id::text || '|' || state || '|' || label from public.chat_channels where id = v_old) = 'baileys|d1d1d1d1-0000-4000-8000-000000000001|active|WhatsApp второй', 'provider, id и состояние обновлены, название сохранено';
  assert (select count(*) from public.chat_threads where channel_id = v_old) = v_threads, 'чаты на месте';
  assert (select count(*) from public.chat_messages) = v_msgs, 'сообщения на месте';
  assert (select deal_id is not null from public.chat_threads where channel_id = v_old and chat_id = '77079990022'), 'сделка чата на месте';
  insert into wb values ('channel', v_old, null);

  -- повтор с тем же id — просто обновление состояния
  r := public.svc_adopt_wa_channel('d1d1d1d1-0000-4000-8000-000000000001', '77000090918', 'disconnected', null);
  assert not (r ->> 'adopted')::boolean and (r ->> 'channel_id')::uuid = v_old, 'повтор — тот же канал';
  assert (select state from public.chat_channels where id = v_old) = 'disconnected', 'состояние обновлено';
  perform public.svc_adopt_wa_channel('d1d1d1d1-0000-4000-8000-000000000001', '77000090918', 'active', null);

  -- другой номер, которого нет — новый канал
  r := public.svc_adopt_wa_channel('d1d1d1d1-0000-4000-8000-000000000002', '77001112233', 'active', 'WhatsApp старый');
  assert (r ->> 'created')::boolean, 'новый номер — новый канал';
  assert (select provider || '|' || transport || '|' || label from public.chat_channels where external_id = 'd1d1d1d1-0000-4000-8000-000000000002') = 'baileys|whatsapp|WhatsApp старый', 'новый канал прямого подключения';
  assert not (select is_default_outbound from public.chat_channels where external_id = 'd1d1d1d1-0000-4000-8000-000000000002'), 'основной уже есть';

  begin
    perform public.svc_adopt_wa_channel('d1d1d1d1-0000-4000-8000-000000000003', 'abc', 'active', null);
    assert false, 'кривой номер не проходит';
  exception when sqlstate '22023' then null;
  end;
end $$;

-- ── синхронизация Wazzup не задваивает номер и не выключает прямое подключение ──
do $$
declare
  v_count int := (select count(*) from public.chat_channels);
begin
  perform public.svc_upsert_chat_channels('[{"external_id":"aaaaaaaa-0000-4000-8000-000000000001","transport":"whatsapp","plain_id":"77000000001","state":"active"},
    {"external_id":"aaaaaaaa-0000-4000-8000-000000000002","transport":"tgapi","plain_id":"demodoors","state":"active"},
    {"external_id":"a2a2a2a2-0000-4000-8000-000000000009","transport":"whatsapp","plain_id":"77000090918","state":"active"}]', true);
  assert (select count(*) from public.chat_channels) = v_count, 'канал Wazzup для номера моста не создан';
  assert (select state || '|' || enabled || '|' || provider from public.chat_channels where id = (select v from wb where k = 'channel')) = 'active|true|baileys', 'прямое подключение не тронуто';
  assert (select state || '|' || enabled from public.chat_channels where external_id = 'aaaaaaaa-0000-4000-8000-000000000001') = 'active|true', 'канал Wazzup с другим номером работает';
end $$;

-- ── история: клиент и чат появляются, заявка и «непрочитано» — нет ──
do $$
declare
  r jsonb;
  v_deals int := (select count(*) from public.deals);
  v_thread uuid;
begin
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000001","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990011","ts":"2026-10-01T08:00:00Z","type":"text","body":"Старое сообщение","preview":"Старое сообщение",
    "contact":{"name":"Клиент из истории","phone":"+77079990011"},"history":true}');
  assert r ->> 'status' = 'inserted', 'история принята: ' || r::text;
  assert not (r ->> 'deal_created')::boolean and (select count(*) from public.deals) = v_deals, 'заявка из истории не создаётся';
  v_thread := (r ->> 'thread_id')::uuid;
  assert (select awaiting_reply_since is null and last_inbound_received_at is null and last_inbound_at = '2026-10-01T08:00:00Z' from public.chat_threads where id = v_thread), 'ни «ждёт ответа», ни «непрочитано»';
  assert exists (select 1 from public.contacts where phone_e164 = '+77079990011' and full_name = 'Клиент из истории'), 'клиент из истории';
  -- ответ с телефона из истории тоже без эффектов
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000002","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990011","ts":"2026-10-01T08:05:00Z","type":"text","body":"Ответили","preview":"Ответили","is_echo":true,"status":"read","history":true}');
  assert r ->> 'status' = 'inserted' and (select origin || '|' || status from public.chat_messages where external_id = 'e1e1e1e1-0000-4000-8000-000000000002') = 'app_echo|read', 'эхо из истории';

  -- то же — живое сообщение: заявка создаётся, чат «ждёт ответа»
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000003","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990011","ts":"2026-11-05T09:00:00Z","type":"text","body":"А сейчас?","preview":"А сейчас?","contact":{"phone":"+77079990011"}}');
  assert (r ->> 'deal_created')::boolean, 'живое сообщение — заявка';
  assert (select awaiting_reply_since = '2026-11-05T09:00:00Z' and last_inbound_received_at is not null from public.chat_threads where id = v_thread), 'ждёт ответа';
  insert into wb values ('thread', v_thread, null);
  insert into wb values ('deal', (r ->> 'deal_id')::uuid, null);
end $$;

-- ── отправка через мост: provider в ответе; эхо файла из CRM узнаётся без автора ──
do $$
declare
  c jsonb;
  r jsonb;
begin
  c := public.svc_create_outbound_chat_message('00000000-0000-0000-0000-0000000000b1', (select v from wb where k = 'thread'),
    'f1f1f1f1-0000-4000-8000-000000000001', 'image', null, '📷 Фото', null,
    '{"storage_path":"chat/d1d1d1d1-0000-4000-8000-000000000001/2026/11/f1f1f1f1-0000-4000-8000-0000000000aa.jpg","mime":"image/jpeg","size":10,"filename":"door.jpg"}');
  assert c ->> 'provider' = 'baileys', 'канал прямого подключения: ' || c::text;
  assert c ->> 'chat_id' = '77079990011', 'номер чата';
  -- эхо пришло раньше подтверждения: own = true — усыновляем строку без автора
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000010","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990011","ts":"2026-11-05T09:01:00Z","type":"image","preview":"📷 Фото","is_echo":true,"own":true,"status":"sent",
    "content_uri":"http://127.0.0.1:3400/media/e1e1e1e1-0000-4000-8000-000000000010?t=abc"}');
  assert r ->> 'status' = 'adopted' and (r ->> 'message_id')::uuid = (c ->> 'message_id')::uuid, 'эхо усыновило отправку из CRM: ' || r::text;
  assert (select status from public.chat_messages where id = (c ->> 'message_id')::uuid) = 'sent', 'статус из эха';
  assert (select awaiting_reply_since is null from public.chat_threads where id = (select v from wb where k = 'thread')), 'ответ снял «ждёт ответа»';
  -- без own и без автора файл не усыновляется (как у Wazzup)
  c := public.svc_create_outbound_chat_message('00000000-0000-0000-0000-0000000000b1', (select v from wb where k = 'thread'),
    'f1f1f1f1-0000-4000-8000-000000000002', 'image', null, '📷 Фото', null,
    '{"storage_path":"chat/d1d1d1d1-0000-4000-8000-000000000001/2026/11/f1f1f1f1-0000-4000-8000-0000000000ab.jpg","mime":"image/jpeg","size":10,"filename":"door.jpg"}');
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000011","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990011","ts":"2026-11-05T09:02:00Z","type":"image","preview":"📷 Фото","is_echo":true,"status":"sent",
    "content_uri":"http://127.0.0.1:3400/media/e1e1e1e1-0000-4000-8000-000000000011?t=abc"}');
  assert r ->> 'status' = 'inserted', 'чужой файл — отдельная строка';
  perform public.svc_fail_outbound_chat_message((c ->> 'message_id')::uuid, 'failed', 'test', null);
end $$;

-- ── история не задваивает сообщения, пришедшие раньше через Wazzup ──
do $$
declare
  r jsonb;
  v_n int;
begin
  -- было через Wazzup (на канале до перевода): «Привет» от 77079990022 в 2026-10-20 08:00
  v_n := (select count(*) from public.chat_messages);
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000050","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990022","ts":"2026-10-20T08:00:03Z","type":"text","body":"Привет","preview":"Привет","history":true}');
  assert r ->> 'status' = 'duplicate', 'то же сообщение из истории — повтор: ' || r::text;
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000051","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990022","ts":"2026-10-20T08:00:30Z","type":"text","body":"Привет","preview":"Привет","catchup":true}');
  assert r ->> 'status' = 'duplicate', 'досланное при подключении — повтор';
  assert (select count(*) from public.chat_messages) = v_n, 'новых строк нет';
  -- другой текст или время дальше 2 минут — это другое сообщение
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000052","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990022","ts":"2026-10-20T08:00:10Z","type":"text","body":"Привет!!","preview":"Привет!!","history":true}');
  assert r ->> 'status' = 'inserted', 'другой текст — новое';
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000053","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990022","ts":"2026-10-20T08:05:00Z","type":"text","body":"Привет","preview":"Привет","history":true}');
  assert r ->> 'status' = 'inserted', 'через 5 минут — новое';
  -- живое сообщение с тем же текстом не сверяется (клиент мог написать «Привет» дважды)
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000054","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990022","ts":"2026-10-20T08:05:20Z","type":"text","body":"Привет","preview":"Привет"}');
  assert r ->> 'status' = 'inserted', 'живое — без сверки';
end $$;

-- ── фото и файлы: то, что пришло через Wazzup, из истории не задваивается ──
do $$
declare
  r jsonb;
  v_n int;
begin
  -- через Wazzup (канал ещё Wazzup): клиент прислал 2 фото и PDF подряд
  perform public.svc_upsert_chat_channels('[{"external_id":"a3a3a3a3-0000-4000-8000-000000000001","transport":"whatsapp","plain_id":"77000090919","state":"active"}]', false);
  perform public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000060","channel_external_id":"a3a3a3a3-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990033","ts":"2026-10-22T10:00:00Z","type":"image","preview":"📷 Фото","content_uri":"https://store.wazzup24.com/a/?filename=1.jpg","contact":{"phone":"+77079990033"}}');
  perform public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000061","channel_external_id":"a3a3a3a3-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990033","ts":"2026-10-22T10:00:01Z","type":"image","body":"вот такую","preview":"📷 Фото · вот такую","content_uri":"https://store.wazzup24.com/b/?filename=2.jpg"}');
  perform public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000062","channel_external_id":"a3a3a3a3-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990033","ts":"2026-10-22T10:00:05Z","type":"document","preview":"📄 смета.pdf","content_uri":"https://store.wazzup24.com/c/?filename=smeta.pdf","filename":"смета.pdf"}');
  perform public.svc_adopt_wa_channel('d1d1d1d1-0000-4000-8000-000000000009', '77000090919', 'active', null);
  v_n := (select count(*) from public.chat_messages);

  -- те же три из истории WhatsApp (другие id, время на пару секунд другое, у фото — подпись или без)
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000070","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000009",
    "chat_type":"whatsapp","chat_id":"77079990033","ts":"2026-10-22T10:00:02Z","type":"image","preview":"📷 Фото","content_uri":"http://127.0.0.1:3400/media/x1?t=a","history":true}');
  assert r ->> 'status' = 'duplicate', 'фото 1 — повтор: ' || r::text;
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000071","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000009",
    "chat_type":"whatsapp","chat_id":"77079990033","ts":"2026-10-22T10:00:03Z","type":"image","body":"вот такую","preview":"📷 Фото · вот такую","content_uri":"http://127.0.0.1:3400/media/x2?t=a","history":true}');
  assert r ->> 'status' = 'duplicate', 'фото 2 — повтор';
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000072","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000009",
    "chat_type":"whatsapp","chat_id":"77079990033","ts":"2026-10-22T10:00:06Z","type":"document","preview":"📄 смета.pdf","content_uri":"http://127.0.0.1:3400/media/x3?t=a","filename":"смета.pdf","history":true}');
  assert r ->> 'status' = 'duplicate', 'PDF — повтор';
  assert (select count(*) from public.chat_messages) = v_n, 'новых строк нет';
  assert not exists (select 1 from public.chat_messages where content_uri like 'http://127.0.0.1:3400/%' and external_id::text like 'e1e1e1e1-0000-4000-8000-00000000007%'), 'файлы второй раз не скачиваются';

  -- фото, которого в CRM не было (пропало, пока Wazzup молчал), — принимается
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000073","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000009",
    "chat_type":"whatsapp","chat_id":"77079990033","ts":"2026-11-04T15:00:00Z","type":"image","preview":"📷 Фото","content_uri":"http://127.0.0.1:3400/media/x4?t=a","history":true}');
  assert r ->> 'status' = 'inserted' and (r ->> 'media_pending')::boolean, 'пропущенное фото — новое, файл будет скачан';
  -- видео в то же время, что фото, — другой вид, не путается
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000074","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000009",
    "chat_type":"whatsapp","chat_id":"77079990033","ts":"2026-10-22T10:00:01Z","type":"video","preview":"🎬 Видео","content_uri":"http://127.0.0.1:3400/media/x5?t=a","history":true}');
  assert r ->> 'status' = 'inserted', 'видео рядом с фото — новое';
end $$;

-- ── удаление сообщения, которого нет, — не событие ──
do $$
declare r jsonb;
begin
  r := public.svc_ingest_chat_message('{"external_id":"e1e1e1e1-0000-4000-8000-000000000099","channel_external_id":"d1d1d1d1-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990011","ts":"2026-11-05T09:03:00Z","type":"text","preview":"","is_deleted":true}');
  assert r ->> 'status' = 'ignored', 'удаление неизвестного — игнорируется: ' || r::text;
  assert not exists (select 1 from public.chat_messages where external_id = 'e1e1e1e1-0000-4000-8000-000000000099'), 'пустая строка не создана';
end $$;

reset role;
select 'wa bridge: ok' as result;
