-- Тесты звонков (Sipuni): внутренние номера, входящий (звонит у двоих, ответил один), повтор события, незнакомый номер →
-- новая заявка, пропущенный → задача «Перезвонить» (одна), исходящий, звонок из CRM, звонок между сотрудниками, записи, права.
-- Используются данные 001/002: сотрудники a1/b1/c1 и клиент +77011234567 с открытыми сделками.

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"webhook"}', false);
end $$;

create temp table cw (k text primary key, v uuid);
grant all on cw to service_role, authenticated;

-- ── внутренние номера ──
do $$
begin
  perform public.svc_set_sipuni_ext('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', '201');
  assert (select sipuni_ext from public.profiles where id = '00000000-0000-0000-0000-0000000000b1') = '201', 'номер менеджера';
  begin
    perform public.svc_set_sipuni_ext('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a1', '201');
    raise exception 'один номер — одному сотруднику';
  exception when raise_exception then
    if sqlerrm <> 'guard:ext_taken' then raise; end if;
  end;
end $$;

-- ── входящий от известного клиента: звонит у двоих, ответил 201, запись разговора ──
do $$
declare
  r jsonb;
  c record;
  v_contact uuid := (select id from public.contacts where phone_e164 = '+77011234567');
  v_deals int := (select count(*) from public.deals);
begin
  r := public.svc_ingest_call_event('{"call_id":"1792569600.100","event":1,"ts":"2026-10-21T09:00:00Z","src_type":1,"dst_type":1,
    "client_phone":"+77011234567","client_raw":"87011234567","line":"77000000001","dedupe_key":"00000000000000000000000000000001"}');
  assert r ->> 'status' = 'created' and not (r ->> 'deal_created')::boolean, 'звонок записан, новой сделки нет';
  select * into c from public.calls where id = (r ->> 'call_id')::uuid;
  assert c.direction = 'in' and c.contact_id = v_contact and c.deal_id is not null and c.status = 'active', 'входящий, клиент и его сделка';
  assert (select count(*) from public.deals) = v_deals, 'сделок не прибавилось';
  insert into cw values ('call_in', c.id);

  perform public.svc_ingest_call_event('{"call_id":"1792569600.100","event":1,"ts":"2026-10-21T09:00:01Z","is_inner":true,"src_type":1,"dst_type":2,
    "short_dst":"201","client_phone":"+77011234567","dedupe_key":"00000000000000000000000000000002"}');
  perform public.svc_ingest_call_event('{"call_id":"1792569600.100","event":1,"ts":"2026-10-21T09:00:01Z","is_inner":true,"src_type":1,"dst_type":2,
    "short_dst":"202","client_phone":"+77011234567","dedupe_key":"00000000000000000000000000000003"}');
  assert (select ringing_exts from public.calls where id = c.id) = '{201,202}', 'звонит у двоих';

  -- повтор того же события
  r := public.svc_ingest_call_event('{"call_id":"1792569600.100","event":1,"ts":"2026-10-21T09:00:01Z","is_inner":true,"src_type":1,"dst_type":2,
    "short_dst":"202","client_phone":"+77011234567","dedupe_key":"00000000000000000000000000000003"}');
  assert r ->> 'status' = 'duplicate', 'повтор отсечён';

  perform public.svc_ingest_call_event('{"call_id":"1792569600.100","event":3,"ts":"2026-10-21T09:00:10Z","src_type":1,"dst_type":2,
    "short_dst":"201","dedupe_key":"00000000000000000000000000000004"}');
  select * into c from public.calls where id = c.id;
  assert c.employee_id = '00000000-0000-0000-0000-0000000000b1' and c.answered_at = timestamptz '2026-10-21T09:00:10Z' and c.ringing_exts = '{}',
    'ответил менеджер 201';

  perform public.svc_ingest_call_event('{"call_id":"1792569600.100","event":2,"ts":"2026-10-21T09:00:11Z","is_inner":true,"src_type":1,"dst_type":2,
    "short_dst":"202","status":"CANCEL","dedupe_key":"00000000000000000000000000000005"}');
  r := public.svc_ingest_call_event('{"call_id":"1792569600.100","event":2,"ts":"2026-10-21T09:00:50Z","src_type":1,"dst_type":2,"short_dst":"201",
    "status":"ANSWER","answer_ts":"2026-10-21T09:00:10Z","record_link":"https://sipuni.com/api/crm/record?id=1792569600.100&hash=abc&user=012345",
    "dedupe_key":"00000000000000000000000000000006"}');
  assert (r ->> 'ended')::boolean and r ->> 'result' = 'answered' and (r ->> 'recording_pending')::boolean, 'разговор, запись ждёт';
  assert (select talk_seconds from public.calls where id = c.id) = 40, 'длительность разговора';
  assert (select count(*) from public.call_events where call_external_id = '1792569600.100') = 6, 'журнал событий';

  -- опоздавшее событие не открывает звонок заново
  perform public.svc_ingest_call_event('{"call_id":"1792569600.100","event":1,"ts":"2026-10-21T09:00:55Z","is_inner":true,"src_type":1,"dst_type":2,
    "short_dst":"203","dedupe_key":"00000000000000000000000000000007"}');
  assert (select status = 'ended' and ringing_exts = '{}' from public.calls where id = c.id), 'завершённый звонок не оживает';
end $$;

-- ── незнакомый номер → клиент и сделка «Новая заявка»; не ответили → пропущенный, задачи нет (нет ответственного) ──
do $$
declare
  r jsonb;
  d record;
begin
  r := public.svc_ingest_call_event('{"call_id":"1792569700.200","event":1,"ts":"2026-10-21T09:10:00Z","src_type":1,"dst_type":1,
    "client_phone":"+77019990011","client_raw":"87019990011","line":"77000000001","dedupe_key":"00000000000000000000000000000011"}');
  assert (r ->> 'deal_created')::boolean, 'новая заявка со звонка';
  select dd.*, s.code as stage_code into d from public.deals dd join public.pipeline_stages s on s.id = dd.stage_id where dd.id = (r ->> 'deal_id')::uuid;
  assert d.stage_code = 'new' and d.owner_id is null and d.source_channel = 'phone', 'этап, без ответственного, источник «телефон»';
  assert (select phone_e164 from public.contacts where id = d.contact_id) = '+77019990011', 'клиент по номеру';
  insert into cw values ('deal_phone', d.id);

  r := public.svc_ingest_call_event('{"call_id":"1792569700.200","event":2,"ts":"2026-10-21T09:10:30Z","src_type":1,"dst_type":1,"status":"NOANSWER",
    "dedupe_key":"00000000000000000000000000000012"}');
  assert r ->> 'result' = 'missed', 'пропущенный';
  assert (select followup_task_id is null from public.calls where external_id = '1792569700.200'), 'без ответственного задачи нет';
end $$;

-- ── пропущенный у клиента с ответственным → задача «Перезвонить» (одна на два пропущенных) ──
do $$
declare
  v_deal uuid := (select v from cw where k = 'deal_phone');
  r jsonb;
begin
  update public.deals set owner_id = '00000000-0000-0000-0000-0000000000b1' where id = v_deal;
  for i in 1..2 loop
    perform public.svc_ingest_call_event(jsonb_build_object('call_id', '1792569800.30' || i, 'event', 1, 'ts', '2026-10-21T09:20:0' || i || 'Z',
      'src_type', 1, 'dst_type', 1, 'client_phone', '+77019990011', 'dedupe_key', md5('m1' || i)));
    r := public.svc_ingest_call_event(jsonb_build_object('call_id', '1792569800.30' || i, 'event', 2, 'ts', '2026-10-21T09:20:3' || i || 'Z',
      'src_type', 1, 'dst_type', 1, 'status', 'NOANSWER', 'dedupe_key', md5('m2' || i)));
    assert r ->> 'result' = 'missed' and (r ->> 'deal_id')::uuid = v_deal, 'пропущенный в ту же сделку';
  end loop;
  assert (select count(*) from public.tasks where deal_id = v_deal and kind = 'call' and status = 'open') = 1, 'одна задача «Перезвонить»';
  assert (select assignee_id from public.tasks where deal_id = v_deal and kind = 'call') = '00000000-0000-0000-0000-0000000000b1', 'задача ответственному';
end $$;

-- ── исходящий с телефона менеджера: занято ──
do $$
declare r jsonb;
begin
  r := public.svc_ingest_call_event('{"call_id":"1792569900.400","event":1,"ts":"2026-10-21T09:30:00Z","src_type":2,"dst_type":1,"short_src":"201",
    "client_phone":"+77011234567","client_raw":"77011234567","dedupe_key":"00000000000000000000000000000041"}');
  assert (select direction || '|' || origin || '|' || employee_id from public.calls where id = (r ->> 'call_id')::uuid)
         = 'out|phone|00000000-0000-0000-0000-0000000000b1', 'исходящий менеджера';
  r := public.svc_ingest_call_event('{"call_id":"1792569900.400","event":2,"ts":"2026-10-21T09:30:20Z","src_type":2,"dst_type":1,"status":"BUSY",
    "dedupe_key":"00000000000000000000000000000042"}');
  assert r ->> 'result' = 'busy', 'занято';
end $$;

-- ── звонок из CRM: заказ → событие АТС (у менеджера звонит телефон) → привязка к сделке, из которой звонили ──
do $$
declare
  q jsonb;
  r jsonb;
  v_deal uuid := (select v from cw where k = 'deal_phone');
begin
  begin
    perform public.svc_request_call('00000000-0000-0000-0000-0000000000a1', '+77019990011', null);
    raise exception 'без внутреннего номера звонить из CRM нельзя';
  exception when raise_exception then
    if sqlerrm <> 'guard:no_sipuni_ext' then raise; end if;
  end;
  q := public.svc_request_call('00000000-0000-0000-0000-0000000000b1', '+77019990011', v_deal);
  assert q ->> 'ext' = '201', 'звонит телефон 201';
  perform public.svc_finish_call_request((q ->> 'request_id')::uuid, true, '555', null);
  -- первое плечо: АТС звонит менеджеру (номер клиента в событии может не прийти)
  r := public.svc_ingest_call_event('{"call_id":"1792570000.500","event":1,"ts":"2026-10-21T09:40:00Z","src_type":1,"dst_type":2,"short_dst":"201",
    "callback":true,"line":"77000000001","dedupe_key":"00000000000000000000000000000051"}');
  assert (select direction || '|' || origin || '|' || client_phone || '|' || deal_id from public.calls where id = (r ->> 'call_id')::uuid)
         = 'out|crm|+77019990011|' || v_deal, 'исходящий из CRM, в сделку';
  assert (select status || '|' || order_id from public.call_requests where id = (q ->> 'request_id')::uuid) = 'linked|555', 'заказ связан';
  r := public.svc_ingest_call_event('{"call_id":"1792570000.500","event":3,"ts":"2026-10-21T09:40:08Z","src_type":2,"dst_type":1,
    "dedupe_key":"00000000000000000000000000000052"}');
  r := public.svc_ingest_call_event('{"call_id":"1792570000.500","event":2,"ts":"2026-10-21T09:41:08Z","src_type":2,"dst_type":1,"status":"ANSWER",
    "dedupe_key":"00000000000000000000000000000053"}');
  assert r ->> 'result' = 'answered' and (select talk_seconds from public.calls where id = (r ->> 'call_id')::uuid) = 60, 'разговор минута';
end $$;

-- ── звонок между сотрудниками — не клиентский ──
do $$
declare r jsonb;
begin
  r := public.svc_ingest_call_event('{"call_id":"1792570100.600","event":1,"ts":"2026-10-21T09:50:00Z","src_type":2,"dst_type":2,"short_src":"201",
    "short_dst":"202","dedupe_key":"00000000000000000000000000000061"}');
  assert r ->> 'status' = 'ignored' and not exists (select 1 from public.calls where external_id = '1792570100.600'), 'внутренний не записан';
end $$;

-- ── записи разговоров ──
do $$
declare
  v_call uuid := (select v from cw where k = 'call_in');
  n int;
begin
  select count(*) into n from public.svc_claim_call_recordings(array[v_call], 5, 60);
  assert n = 1, 'запись взята в работу';
  select count(*) into n from public.svc_claim_call_recordings(array[v_call], 5, 60);
  assert n = 0, 'второй процесс не берёт';
  perform public.svc_set_call_recording_result(v_call, 'retry', null, null, null, 'http_404');
  assert (select recording_status = 'pending' and recording_next_attempt_at > now() from public.calls where id = v_call), 'повтор позже';
  update public.calls set recording_next_attempt_at = now() - interval '1 second' where id = v_call;
  perform 1 from public.svc_claim_call_recordings(null, 5, 60);
  perform public.svc_set_call_recording_result(v_call, 'stored', 'calls/2026/10/0b6c2d1e-2f0a-4c7e-9d6a-1c2b3a4d5e6f.mp3', 'audio/mpeg', 4096, null);
  assert (select recording_status from public.calls where id = v_call) = 'stored', 'запись сохранена';
end $$;

-- ── зависший звонок (АТС не прислала завершение) закрывается фоновой задачей ──
do $$
declare r jsonb;
begin
  r := public.svc_ingest_call_event(jsonb_build_object('call_id', '1792570200.700', 'event', 1, 'ts', now() - interval '20 minutes',
    'src_type', 1, 'dst_type', 1, 'client_phone', '+77011234567', 'dedupe_key', md5('stale1')));
  r := public.svc_ingest_call_event(jsonb_build_object('call_id', '1792570300.800', 'event', 1, 'ts', now() - interval '1 minute',
    'src_type', 1, 'dst_type', 1, 'client_phone', '+77011234567', 'dedupe_key', md5('stale2')));
  assert public.svc_close_stale_calls(600, 14400) = 1, 'закрыт только давний';
  assert (select status || '|' || result || '|' || hangup_status from public.calls where external_id = '1792570200.700') = 'ended|missed|STALE', 'итог вычислен CRM';
  assert (select status from public.calls where external_id = '1792570300.800') = 'active', 'свежий звонок не тронут';
  begin
    perform public.svc_close_stale_calls(10, 14400);
    raise exception 'слишком короткий срок';
  exception when sqlstate '22023' then null;
  end;
end $$;

-- ── неизменяемость ──
do $$
begin
  begin
    update public.calls set direction = 'out' where id = (select v from cw where k = 'call_in');
    raise exception 'направление звонка менять нельзя';
  exception when raise_exception then
    if sqlerrm <> 'append_only' then raise; end if;
  end;
  begin
    update public.calls set status = 'active', ended_at = null, result = null where id = (select v from cw where k = 'call_in');
    raise exception 'завершённый звонок не оживает';
  exception when raise_exception then
    if sqlerrm <> 'append_only' then raise; end if;
  end;
  begin
    delete from public.calls where id = (select v from cw where k = 'call_in');
    raise exception 'звонки не удаляются';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.call_events set event = 2;
    raise exception 'журнал событий — только добавление';
  exception when insufficient_privilege then null;
  end;
end $$;

do $$ begin perform set_config('request.headers', '', false); end $$;
reset role;

-- ── права чтения ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.calls) >= 5, 'менеджер видит звонки';
  begin
    perform 1 from public.call_events;
    raise exception 'события АТС — только сервер';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.call_requests;
    raise exception 'заказы звонков — только сервер';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.svc_ingest_call_event('{}');
    raise exception 'менеджер не вызывает приём событий АТС';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.calls) = 0, 'замерщик не видит звонки';
end $$;
reset role;

set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.calls) = 0, 'руководитель без MFA не видит звонки';
end $$;
reset role;

select 'calls: ok' as result;
