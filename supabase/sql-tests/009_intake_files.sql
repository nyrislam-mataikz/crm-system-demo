-- Новые заявки как в amoCRM (менеджеры по кругу, звонок — ответившему, заявки с сайта), номер договора, файлы сделки.
-- Используются данные 001–004: a1 (руководитель), b1 (менеджер, внутренний 201), c1 (замерщик), канал WhatsApp из 003.

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000f1', 'manager2@test.kz');
insert into public.profiles (id, full_name, email, role, active, auto_assign)
values ('00000000-0000-0000-0000-0000000000f1', 'Диана', 'manager2@test.kz', 'manager', true, true);
update public.profiles set auto_assign = true where id = '00000000-0000-0000-0000-0000000000b1';
-- замерщика в круг не берём, даже если галочка стоит
update public.profiles set auto_assign = true where id = '00000000-0000-0000-0000-0000000000c1';
-- заявки получают только те, кто на смене («Начать смену», 21.11): оба менеджера начали смену вовремя;
-- счётчики круга за сегодня обнулены (поровну — значит по очереди)
insert into public.shift_days (profile_id, day, started_at, late) values
  ('00000000-0000-0000-0000-0000000000b1', (now() at time zone 'Asia/Almaty')::date, now() - interval '1 minute', false),
  ('00000000-0000-0000-0000-0000000000f1', (now() at time zone 'Asia/Almaty')::date, now() - interval '1 minute', false);
update app.lead_rotation set day = null, day_count = 0;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"webhook"}', false);
end $$;

-- ── по кругу: двое менеджеров получают заявки по очереди ──
do $$
declare
  o text[] := '{}';
  v uuid;
begin
  for i in 1..4 loop
    v := app.next_lead_owner();
    o := o || v::text;
  end loop;
  assert o[1] <> o[2] and o[1] = o[3] and o[2] = o[4], 'по очереди: ' || o::text;
  assert o[1] in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1')
     and o[2] in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1'), 'только менеджеры с галочкой';
end $$;

-- ── WhatsApp от нового номера → сделка сразу у следующего по кругу, ему уведомление ──
do $$
declare
  r jsonb;
  v_next uuid;
  d record;
begin
  -- кто следующий: тот, кто дольше всех без заявки
  select p.id into v_next from public.profiles p left join app.lead_rotation l on l.profile_id = p.id
  where p.auto_assign and p.active and p.role in ('admin', 'manager') order by l.last_assigned_at nulls first, p.full_name, p.id limit 1;
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000901","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77075550901","ts":"2026-10-29T08:00:00Z","type":"text","body":"Здравствуйте","preview":"Здравствуйте",
    "contact":{"name":"Ерлан"}}');
  assert (r ->> 'deal_created')::boolean, 'новая сделка';
  select * into d from public.deals where id = (r ->> 'deal_id')::uuid;
  assert d.owner_id = v_next, 'ответственный — следующий по кругу';
  assert exists (select 1 from public.notifications where user_id = v_next and deal_id = d.id and kind = 'lead_assigned'), 'уведомление о новой заявке';
end $$;

-- ── круг выключен → заявка без ответственного, как раньше ──
do $$
declare
  r jsonb;
begin
  update public.settings set auto_assign_leads = false where id;
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000000902","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77075550902","ts":"2026-10-29T08:01:00Z","type":"text","body":"Цена?","preview":"Цена?"}');
  assert (select owner_id is null from public.deals where id = (r ->> 'deal_id')::uuid), 'без ответственного';
  update public.settings set auto_assign_leads = true where id;
end $$;

-- ── звонок с нового номера: ответил 201 → сделка его ──
do $$
declare
  r jsonb;
  v_deal uuid;
begin
  r := public.svc_ingest_call_event('{"call_id":"1793260800.901","event":1,"ts":"2026-10-29T09:00:00Z","src_type":1,"dst_type":1,
    "client_phone":"+77075550903","client_raw":"87075550903","line":"77000000001","dedupe_key":"00000000000000000000000000000901"}');
  assert (r ->> 'deal_created')::boolean, 'сделка со звонка';
  v_deal := (r ->> 'deal_id')::uuid;
  perform public.svc_ingest_call_event('{"call_id":"1793260800.901","event":3,"ts":"2026-10-29T09:00:05Z","src_type":1,"dst_type":2,
    "short_dst":"201","dedupe_key":"00000000000000000000000000000902"}');
  assert (select owner_id from public.deals where id = v_deal) = '00000000-0000-0000-0000-0000000000b1', 'сделка — ответившему';
end $$;

-- ── пропущенный с нового номера → следующему по кругу и задача «Перезвонить» ему ──
do $$
declare
  r jsonb;
  v_deal uuid;
  v_owner uuid;
begin
  r := public.svc_ingest_call_event('{"call_id":"1793260800.902","event":1,"ts":"2026-10-29T09:10:00Z","src_type":1,"dst_type":1,
    "client_phone":"+77075550904","client_raw":"87075550904","line":"77000000001","dedupe_key":"00000000000000000000000000000903"}');
  v_deal := (r ->> 'deal_id')::uuid;
  assert (select owner_id is null from public.deals where id = v_deal), 'пока звонит — без ответственного';
  perform public.svc_ingest_call_event('{"call_id":"1793260800.902","event":2,"ts":"2026-10-29T09:10:30Z","src_type":1,"dst_type":1,
    "status":"NOANSWER","dedupe_key":"00000000000000000000000000000904"}');
  select owner_id into v_owner from public.deals where id = v_deal;
  assert v_owner is not null, 'пропущенный — следующему по кругу';
  assert exists (select 1 from public.tasks where deal_id = v_deal and assignee_id = v_owner and kind = 'call' and status = 'open'),
    'задача «Перезвонить» — ему же';
end $$;

-- ── заявка с сайта: новый клиент → сделка, примечание с формой; повтор отсечён; вторая заявка — в ту же сделку ──
do $$
declare
  r jsonb;
  v_deal uuid;
  d record;
begin
  r := public.svc_ingest_site_lead(jsonb_build_object('dedupe_key', repeat('a', 64), 'name', 'Асель', 'phone', '+77075550905',
    'email', 'asel@test.kz', 'title', 'Заявка с сайта', 'details', 'Форма: Расчёт' || chr(10) || 'Двери: 3', 'payload', '{"Name":"Асель"}'::jsonb));
  assert r ->> 'status' = 'created' and (r ->> 'deal_created')::boolean, 'сделка с сайта';
  v_deal := (r ->> 'deal_id')::uuid;
  select dd.*, s.code as stage_code into d from public.deals dd join public.pipeline_stages s on s.id = dd.stage_id where dd.id = v_deal;
  assert d.stage_code = 'new' and d.source_channel = 'website' and d.owner_id is not null, 'этап, источник, ответственный';
  assert (select full_name from public.contacts where id = d.contact_id) = 'Асель', 'клиент с именем';
  assert exists (select 1 from public.notes where deal_id = v_deal and kind = 'system' and body like '%Двери: 3%'), 'данные формы в ленте';

  r := public.svc_ingest_site_lead(jsonb_build_object('dedupe_key', repeat('a', 64), 'phone', '+77075550905', 'details', 'x'));
  assert r ->> 'status' = 'duplicate', 'повтор отсечён';

  r := public.svc_ingest_site_lead(jsonb_build_object('dedupe_key', repeat('b', 64), 'name', 'Асель', 'phone', '+77075550905', 'details', 'Ещё вопрос'));
  assert (r ->> 'deal_id')::uuid = v_deal and not (r ->> 'deal_created')::boolean, 'вторая заявка — в открытую сделку';
  assert exists (select 1 from public.notifications where deal_id = v_deal and kind = 'site_lead_repeat'), 'ответственному — о повторной заявке';

  begin
    perform public.svc_ingest_site_lead(jsonb_build_object('dedupe_key', repeat('c', 64), 'name', 'Без контактов'));
    raise exception 'без телефона и почты не принимаем';
  exception when raise_exception then
    if sqlerrm <> 'invalid' then raise; end if;
  end;
end $$;

-- ── номер договора: в ленте сделки и в поиске ──
do $$
declare
  v_deal uuid := (select id from public.deals where contract_number is null and archived_at is null order by created_at limit 1);
begin
  perform set_config('app.actor_id', '00000000-0000-0000-0000-0000000000b1', true);
  update public.deals set contract_number = 'Д-2026/15' where id = v_deal;
  assert exists (select 1 from public.deal_events where deal_id = v_deal and kind = 'fields_changed' and payload ? 'contract_number'), 'в ленте';
  assert (select contract_number from public.deal_board_items where id = v_deal) = 'Д-2026/15', 'в представлении доски';
  begin
    update public.deals set contract_number = '   ' where id = v_deal;
    raise exception 'пустой номер не принимаем';
  exception when check_violation then null;
  end;
end $$;

-- ── файлы сделки: подпись меняется, остальное — нет; удаление мягкое ──
create temp table fw (k text primary key, v uuid);
grant all on fw to service_role, authenticated;
do $$
declare
  v_deal uuid := (select id from public.deals where archived_at is null order by created_at limit 1);
  v_file uuid;
begin
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, filename, note, uploaded_by)
  values (v_deal, 'deal/x/1.jpg', 'image/jpeg', 1000, 'фасад.jpg', 'Фото проёма', '00000000-0000-0000-0000-0000000000b1')
  returning id into v_file;
  insert into fw values ('file', v_file), ('deal', v_deal);
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, filename, note, uploaded_by)
  values (v_deal, 'deal/x/2.pdf', 'application/pdf', 2000, 'договор.pdf', 'Договор', '00000000-0000-0000-0000-0000000000b1');

  update public.deal_files set note = 'Фото проёма, вид с коридора' where id = v_file;
  assert (select version from public.deal_files where id = v_file) = 2, 'подпись изменена';
  begin
    update public.deal_files set storage_path = 'deal/x/evil.jpg' where id = v_file;
    raise exception 'путь не меняется';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;
  begin
    insert into public.deal_files (deal_id, storage_path, mime, size_bytes, note, uploaded_by)
    values (v_deal, 'deal/x/3.jpg', 'image/jpeg', 10, '  ', '00000000-0000-0000-0000-0000000000b1');
    raise exception 'пробелы вместо подписи не принимаем (пустая подпись — null)';
  exception when check_violation then null;
  end;
  -- подпись по желанию: файл без подписи сохраняется, подпись можно дописать и стереть
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, filename, note, uploaded_by)
  values (v_deal, 'deal/x/4.jpg', 'image/jpeg', 10, 'IMG_0001.jpg', null, '00000000-0000-0000-0000-0000000000b1');
  update public.deal_files set note = 'Замер кухни' where storage_path = 'deal/x/4.jpg';
  update public.deal_files set note = null where storage_path = 'deal/x/4.jpg';
  assert (select note is null and version = 3 from public.deal_files where storage_path = 'deal/x/4.jpg'), 'файл без подписи';
  begin
    delete from public.deal_files where id = v_file;
    raise exception 'удаление запрещено';
  exception when insufficient_privilege or raise_exception then
    if sqlerrm = 'удаление запрещено' then raise; end if;
  end;
  update public.deal_files set deleted_at = now(), deleted_by = '00000000-0000-0000-0000-0000000000a1' where storage_path = 'deal/x/2.pdf';
  begin
    update public.deal_files set note = 'вернуть' where storage_path = 'deal/x/2.pdf';
    raise exception 'удалённый не правится';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;
  assert exists (select 1 from public.audit_log where table_name = 'deal_files' and record_id = v_file::text and action = 'update'), 'в журнале';
end $$;
reset role;

-- менеджер видит неудалённые файлы, замерщик — ничего; писать сам не может
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.deal_files where deal_id = (select v from fw where k = 'deal')) = 2, 'менеджеру — без удалённого';
  begin
    update public.deal_files set note = 'взлом' where id = (select v from fw where k = 'file');
    raise exception 'менеджер пишет напрямую';
  exception when insufficient_privilege then null;
  end;
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.deal_files) = 0, 'замерщику не видно';
  assert (select count(*) from public.site_leads) = 0, 'журнал заявок закрыт';
exception when insufficient_privilege then null;
end $$;
reset role;

select 'intake and files: ok' as result;
