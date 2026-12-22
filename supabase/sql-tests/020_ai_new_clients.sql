-- ИИ «только новым клиентам»: отметка «новый клиент» у чата (первое сообщение без прошлой переписки) снимается, когда
-- сотрудник сам пишет в чат; в этом режиме в очередь ответов ИИ попадают только чаты новых клиентов.
-- Используются данные 001–004: a1 (руководитель), канал WhatsApp и клиент 77051112233 с перепиской из 003.

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false);
end $$;

do $$
declare
  ch constant text := 'aaaaaaaa-0000-4000-8000-000000000001';
  ts text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  r jsonb;
  v_new uuid;
  v_old uuid;
  v_hist uuid;
  v_call uuid;
begin
  -- 1. номер пишет впервые — чат нового клиента; следующее его сообщение отметку не меняет
  r := public.svc_ingest_chat_message(jsonb_build_object('external_id', 'bbbbbbbb-0000-4000-8000-000000020001', 'channel_external_id', ch,
    'chat_type', 'whatsapp', 'chat_id', '77079992001', 'ts', ts, 'type', 'text', 'body', 'Здравствуйте', 'preview', 'Здравствуйте'));
  select id into v_new from public.chat_threads where chat_type = 'whatsapp' and chat_id = '77079992001';
  assert (select ai_new_client from public.chat_threads where id = v_new), 'первое сообщение — новый клиент';
  r := public.svc_ingest_chat_message(jsonb_build_object('external_id', 'bbbbbbbb-0000-4000-8000-000000020002', 'channel_external_id', ch,
    'chat_type', 'whatsapp', 'chat_id', '77079992001', 'ts', ts, 'type', 'text', 'body', 'Сколько стоит?', 'preview', 'Сколько стоит?'));
  assert (select ai_new_client from public.chat_threads where id = v_new), 'второе сообщение — всё ещё новый';

  -- 2. клиент, с которым уже была переписка, — не новый
  r := public.svc_ingest_chat_message(jsonb_build_object('external_id', 'bbbbbbbb-0000-4000-8000-000000020003', 'channel_external_id', ch,
    'chat_type', 'whatsapp', 'chat_id', '77051112233', 'ts', ts, 'type', 'text', 'body', 'Это снова я', 'preview', 'Это снова я'));
  select id into v_old from public.chat_threads where chat_type = 'whatsapp' and chat_id = '77051112233';
  assert not (select ai_new_client from public.chat_threads where id = v_old), 'давний клиент — не новый';

  -- 3. старое сообщение (догрузка истории WhatsApp) клиента новым не делает
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000020004","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079992002","ts":"2026-01-10T08:00:00Z","type":"text","body":"Давнее","preview":"Давнее"}');
  select id into v_hist from public.chat_threads where chat_type = 'whatsapp' and chat_id = '77079992002';
  assert not (select ai_new_client from public.chat_threads where id = v_hist), 'сообщение из истории — не новый';

  -- 4. звонил в WhatsApp, но не писал — для ИИ новый клиент
  r := public.svc_ingest_chat_message(jsonb_build_object('external_id', 'bbbbbbbb-0000-4000-8000-000000020005', 'channel_external_id', ch,
    'chat_type', 'whatsapp', 'chat_id', '77079992003', 'ts', ts, 'type', 'missing_call', 'preview', 'Пропущенный звонок'));
  r := public.svc_ingest_chat_message(jsonb_build_object('external_id', 'bbbbbbbb-0000-4000-8000-000000020006', 'channel_external_id', ch,
    'chat_type', 'whatsapp', 'chat_id', '77079992003', 'ts', ts, 'type', 'text', 'body', 'Не дозвонился', 'preview', 'Не дозвонился'));
  select id into v_call from public.chat_threads where chat_type = 'whatsapp' and chat_id = '77079992003';
  assert (select ai_new_client from public.chat_threads where id = v_call), 'пропущенный звонок — не переписка';

  -- 5. режим «только новым»: в очередь — только чат нового клиента
  update public.ai_settings set enabled = true, new_clients_only = true where id;
  perform public.svc_ai_enqueue(array[v_new, v_old], 5);
  assert exists (select 1 from app.ai_reply_jobs where thread_id = v_new), 'новый — в очереди';
  assert not exists (select 1 from app.ai_reply_jobs where thread_id = v_old), 'давний — не в очереди';

  -- 6. менеджер ответил с телефона — чат больше не новый, ИИ в нём не отвечает и после нового сообщения клиента
  r := public.svc_ingest_chat_message(jsonb_build_object('external_id', 'bbbbbbbb-0000-4000-8000-000000020007', 'channel_external_id', ch,
    'chat_type', 'whatsapp', 'chat_id', '77079992001', 'ts', ts, 'type', 'text', 'body', 'Здравствуйте! Сейчас подскажу', 'preview', 'x',
    'is_echo', true, 'status', 'sent'));
  assert not (select ai_new_client from public.chat_threads where id = v_new), 'менеджер ответил — не новый';
  delete from app.ai_reply_jobs where thread_id = v_new;
  r := public.svc_ingest_chat_message(jsonb_build_object('external_id', 'bbbbbbbb-0000-4000-8000-000000020008', 'channel_external_id', ch,
    'chat_type', 'whatsapp', 'chat_id', '77079992001', 'ts', ts, 'type', 'text', 'body', 'Спасибо', 'preview', 'Спасибо'));
  assert not (select ai_new_client from public.chat_threads where id = v_new), 'после ответа менеджера — насовсем';
  perform public.svc_ai_enqueue(array[v_new], 5);
  assert not exists (select 1 from app.ai_reply_jobs where thread_id = v_new), 'после ответа менеджера — не в очереди';

  -- 7. режим выключен — ИИ отвечает всем, как раньше
  update public.ai_settings set new_clients_only = false where id;
  perform public.svc_ai_enqueue(array[v_old], 5);
  assert exists (select 1 from app.ai_reply_jobs where thread_id = v_old), 'режим выключен — давний в очереди';

  delete from app.ai_reply_jobs where thread_id in (v_new, v_old, v_hist, v_call);
  update public.ai_settings set enabled = false where id;
end $$;
reset role;

-- отметку читает сотрудник (для подписи в окне чата), но изменить напрямую не может
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  begin
    update public.chat_threads set ai_new_client = true where chat_id = '77051112233';
    raise exception 'менеджер меняет отметку напрямую';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'ai new clients: ok' as result;
