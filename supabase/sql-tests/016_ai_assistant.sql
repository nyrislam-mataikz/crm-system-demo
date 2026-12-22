-- ИИ-помощник: настройки (одна строка), очередь ответов (новое сообщение отодвигает ответ, взятая задача не теряется,
-- если клиент дописал во время работы), ответ ИИ (идемпотентно, «усыновление» эха), пауза в чате, расшифровки,
-- права: настройки, база знаний и журнал — только руководитель; функции — только сервер.
-- Свой канал и чат (данные других тестов не трогаются). Сотрудники из 001: a1 — руководитель, b1 — менеджер.

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"system"}', false);
end $$;

create temp table ai (k text primary key, v uuid, t timestamptz);
grant all on ai to service_role, authenticated;

do $$
declare
  r jsonb;
  v_thread uuid;
  v_job record;
  v_due timestamptz;
  v_msg uuid;
  v_ai uuid;
begin
  perform public.svc_adopt_wa_channel('d3d3d3d3-0000-4000-8000-000000000001', '77000090931', 'active', 'WhatsApp ИИ-тест');
  r := public.svc_ingest_chat_message('{"external_id":"e3e3e3e3-0000-4000-8000-000000000001","channel_external_id":"d3d3d3d3-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990031","ts":"2026-11-06T08:00:00Z","type":"text","body":"Сколько стоит дверь?","preview":"Сколько стоит дверь?","contact":{"phone":"+77079990031"}}');
  v_thread := (r ->> 'thread_id')::uuid;
  assert r ->> 'status' = 'inserted' and v_thread is not null, 'чат создан: ' || r::text;
  insert into ai values ('thread', v_thread, null);

  -- ── выключен — в очередь не ставит ──
  assert (select not enabled and schedule = 'always' and reply_delay_sec = 15 from public.ai_settings), 'по умолчанию выключен';
  assert public.svc_ai_enqueue(array[v_thread], null) = 0, 'выключен — 0';
  assert not exists (select 1 from app.ai_reply_jobs where thread_id = v_thread), 'очередь пуста';

  -- ── включён — задержка из настроек; повтор отодвигает срок ──
  update public.ai_settings set enabled = true, reply_delay_sec = 10;
  assert public.svc_ai_enqueue(array[v_thread, v_thread], null) = 10, 'задержка из настроек';
  select * into v_job from app.ai_reply_jobs where thread_id = v_thread;
  assert v_job.due_at between now() + interval '9 seconds' and now() + interval '11 seconds', 'срок через 10 с';
  assert (select count(*) from public.svc_ai_claim_jobs(5) where job_thread_id = v_thread) = 0, 'срок не подошёл — не берётся';

  -- ── взять: подошедшая задача берётся один раз ──
  update app.ai_reply_jobs set due_at = now() - interval '1 second' where thread_id = v_thread;
  v_due := (select due_at from app.ai_reply_jobs where thread_id = v_thread);
  assert (select count(*) from public.svc_ai_claim_jobs(5) where job_thread_id = v_thread and job_attempts = 1) = 1, 'взята';
  assert (select count(*) from public.svc_ai_claim_jobs(5) where job_thread_id = v_thread) = 0, 'второй раз не берётся';

  -- клиент дописал, пока шла работа: срок сдвинулся, задача после завершения остаётся (разблокированной)
  perform public.svc_ai_enqueue(array[v_thread], 30);
  perform public.svc_ai_finish_job(v_thread, v_due, null);
  select * into v_job from app.ai_reply_jobs where thread_id = v_thread;
  assert v_job.thread_id is not null and v_job.locked_until is null and v_job.attempts = 0, 'задача осталась для новой пачки';

  -- повтор позже и завершение
  update app.ai_reply_jobs set due_at = now() - interval '1 second' where thread_id = v_thread;
  v_due := (select due_at from app.ai_reply_jobs where thread_id = v_thread);
  perform public.svc_ai_claim_jobs(5);
  perform public.svc_ai_finish_job(v_thread, v_due, 30);
  assert (select due_at > now() + interval '25 seconds' and locked_until is null from app.ai_reply_jobs where thread_id = v_thread), 'повтор через 30 с';
  v_due := (select due_at from app.ai_reply_jobs where thread_id = v_thread);
  perform public.svc_ai_finish_job(v_thread, v_due, null);
  assert not exists (select 1 from app.ai_reply_jobs where thread_id = v_thread), 'готово — удалена';

  -- ── ответ ИИ: строка от «ИИ», повтор с тем же ключом — та же строка ──
  r := public.svc_create_ai_chat_message(v_thread, 'f3f3f3f3-0000-4000-8000-000000000001', 'Здравствуйте! Цена зависит от размера.', 'Здравствуйте!');
  v_ai := (r ->> 'message_id')::uuid;
  assert not (r ->> 'existing')::boolean and r ->> 'provider' = 'baileys' and not (r ->> 'claimed')::boolean, 'создан: ' || r::text;
  assert (select origin || '|' || direction || '|' || author_name || '|' || status || '|' || (sender_id is null)::text from public.chat_messages where id = v_ai)
         = 'ai|out|ИИ|pending|true', 'строка ИИ';
  r := public.svc_create_ai_chat_message(v_thread, 'f3f3f3f3-0000-4000-8000-000000000001', 'другой текст', 'другой');
  assert (r ->> 'existing')::boolean and (r ->> 'message_id')::uuid = v_ai, 'повтор не создаёт вторую строку';
  assert (select awaiting_reply_since is not null from public.chat_threads where id = v_thread), 'до подтверждения клиент ещё ждёт';
  perform public.svc_finalize_outbound_chat_message(v_ai, 'e3e3e3e3-0000-4000-8000-0000000000a1');
  assert (select external_id = 'e3e3e3e3-0000-4000-8000-0000000000a1' and status = 'accepted' from public.chat_messages where id = v_ai), 'отправка подтверждена';
  assert (select awaiting_reply_since is null from public.chat_threads where id = v_thread), 'ответ ИИ снимает «ждёт ответа»';
  -- эхо уже подтверждённого — повтор
  r := public.svc_ingest_chat_message('{"external_id":"e3e3e3e3-0000-4000-8000-0000000000a1","channel_external_id":"d3d3d3d3-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990031","ts":"2026-11-06T08:01:00Z","type":"text","body":"Здравствуйте! Цена зависит от размера.","preview":"x","is_echo":true,"own":true}');
  assert r ->> 'status' = 'duplicate', 'эхо подтверждённого — дубль';

  -- эхо пришло раньше подтверждения — «усыновляет» строку ИИ (а не появляется как ответ с телефона)
  r := public.svc_create_ai_chat_message(v_thread, 'f3f3f3f3-0000-4000-8000-000000000002', 'Передаю менеджеру.', 'Передаю менеджеру.');
  v_ai := (r ->> 'message_id')::uuid;
  r := public.svc_ingest_chat_message('{"external_id":"e3e3e3e3-0000-4000-8000-0000000000a2","channel_external_id":"d3d3d3d3-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990031","ts":"2026-11-06T08:02:00Z","type":"text","body":"Передаю менеджеру.","preview":"x","is_echo":true,"own":true,"status":"sent"}');
  assert r ->> 'status' = 'adopted' and (r ->> 'message_id')::uuid = v_ai, 'эхо усыновило строку ИИ: ' || r::text;
  assert not exists (select 1 from public.chat_messages where thread_id = v_thread and origin = 'app_echo'), 'нет «ответа с телефона»';
  perform public.svc_finalize_outbound_chat_message(v_ai, 'e3e3e3e3-0000-4000-8000-0000000000a2');
  assert (select duplicate_of is null and status = 'sent' from public.chat_messages where id = v_ai), 'подтверждение после эха — без копии';

  -- сбой отправки ответа ИИ
  r := public.svc_create_ai_chat_message(v_thread, 'f3f3f3f3-0000-4000-8000-000000000003', 'Третий', 'Третий');
  perform public.svc_fail_outbound_chat_message((r ->> 'message_id')::uuid, 'failed', 'not_connected', 'WhatsApp не подключён');
  assert (select status from public.chat_messages where id = (r ->> 'message_id')::uuid) = 'failed', 'сбой записан';

  -- ── ограничения строки ИИ ──
  begin
    insert into public.chat_messages (thread_id, channel_id, contact_id, direction, origin, client_msg_id, sender_id, type, body, status, msg_timestamp)
    select id, channel_id, contact_id, 'out', 'ai', gen_random_uuid(), '00000000-0000-0000-0000-0000000000b1', 'text', 'x', 'pending', now()
    from public.chat_threads where id = v_thread;
    raise exception 'ИИ с сотрудником';
  exception when check_violation then null;
  end;
  begin
    insert into public.chat_messages (thread_id, channel_id, contact_id, direction, origin, external_id, type, body, msg_timestamp)
    select id, channel_id, contact_id, 'in', 'ai', gen_random_uuid(), 'text', 'x', now() from public.chat_threads where id = v_thread;
    raise exception 'входящее от ИИ';
  exception when check_violation then null;
  end;

  -- ── расшифровка голосового — можно дописать (остальное в сообщении неизменно) ──
  r := public.svc_ingest_chat_message('{"external_id":"e3e3e3e3-0000-4000-8000-000000000002","channel_external_id":"d3d3d3d3-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990031","ts":"2026-11-06T08:03:00Z","type":"audio","preview":"Голосовое","content_uri":"http://127.0.0.1:3400/media/x"}');
  v_msg := (r ->> 'message_id')::uuid;
  update public.chat_messages set transcript = 'А сроки какие?' where id = v_msg;
  assert (select transcript from public.chat_messages where id = v_msg) = 'А сроки какие?', 'расшифровка записана';
  begin
    update public.chat_messages set body = 'подмена' where id = v_msg;
    raise exception 'текст менять нельзя';
  exception when raise_exception then
    if sqlerrm <> 'append_only' then raise; end if;
  end;

  -- ── пауза в чате; передача менеджеру возвращает «ждёт ответа» ──
  perform public.svc_set_thread_ai(v_thread, 'infinity', false);
  assert (select ai_paused_until = 'infinity' from public.chat_threads where id = v_thread), 'выключен в чате';
  update public.chat_threads set awaiting_reply_since = null where id = v_thread;
  perform public.svc_set_thread_ai(v_thread, now() + interval '1 day', true);
  assert (select ai_paused_until > now() and awaiting_reply_since is not null from public.chat_threads where id = v_thread), 'пауза и «ждёт ответа»';
  perform public.svc_set_thread_ai(v_thread, null, false);

  -- ── база знаний: мягкое удаление, удалённую не правят ──
  insert into public.ai_knowledge (title, content, created_by) values ('Цены', 'от 120 000 ₸', '00000000-0000-0000-0000-0000000000a1') returning id into v_msg;
  insert into ai values ('kb', v_msg, null);
  insert into public.ai_knowledge (title, content, created_by) values ('Старое', 'убрать', '00000000-0000-0000-0000-0000000000a1');
  update public.ai_knowledge set deleted_at = now(), deleted_by = '00000000-0000-0000-0000-0000000000a1' where title = 'Старое';
  begin
    update public.ai_knowledge set content = 'вернуть' where title = 'Старое';
    raise exception 'удалённую правят';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;
  begin
    insert into public.ai_knowledge (title, content, created_by) values ('  ', 'x', '00000000-0000-0000-0000-0000000000a1');
    raise exception 'пустой заголовок';
  exception when check_violation then null;
  end;

  insert into public.ai_runs (thread_id, outcome, model, tokens_in, tokens_out) values (v_thread, 'replied', 'gemini-3.1-flash-lite', 900, 40);
  update public.ai_settings set enabled = false;
  assert exists (select 1 from public.audit_log where table_name = 'ai_settings' and action = 'update'), 'изменения настроек в журнале';
end $$;
reset role;

-- ── менеджер: ни настроек, ни базы знаний, ни журнала ИИ; функции очереди недоступны ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.ai_settings) = 0, 'менеджеру настройки ИИ не видны';
  assert (select count(*) from public.ai_knowledge) = 0, 'менеджеру база знаний не видна';
  assert (select count(*) from public.ai_runs) = 0, 'менеджеру журнал ИИ не виден';
  begin
    perform public.svc_ai_enqueue(array[(select v from ai where k = 'thread')], 1);
    raise exception 'менеджер ставит в очередь';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.svc_set_thread_ai((select v from ai where k = 'thread'), null, false);
    raise exception 'менеджер выключает ИИ напрямую';
  exception when insufficient_privilege then null;
  end;
  begin
    perform count(*) from app.ai_reply_jobs;
    raise exception 'менеджер видит очередь';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── руководитель (с подтверждённым входом) видит ──
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$
begin
  assert (select count(*) from public.ai_settings) = 1, 'руководителю настройки видны';
  assert (select count(*) from public.ai_knowledge where id = (select v from ai where k = 'kb')) = 1, 'база знаний видна';
  assert not exists (select 1 from public.ai_knowledge where title = 'Старое'), 'удалённая не видна';
  assert (select count(*) from public.ai_runs) >= 1, 'журнал виден';
  begin
    update public.ai_settings set enabled = true;
    raise exception 'руководитель пишет напрямую';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'ai assistant: ok' as result;
