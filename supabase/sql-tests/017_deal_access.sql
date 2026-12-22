-- Менеджер видит только свои сделки (06.11): свои, без ответственного и общие (пока идёт раздача); руководитель и цех — все.
-- «Взять эту сделку», смена ответственного уносит задачи, график смен, круг только по тем, кто на смене, очередь ночных заявок.
-- Используются данные 001: a1 (руководитель), b1 (менеджер), c1 (замерщик). Здесь добавляются b2 (менеджер) и b3 (цех).

create temp table da (k text primary key, v uuid);
grant all on da to authenticated, service_role;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000b2', 'access-b2@test.kz'),
  ('00000000-0000-0000-0000-0000000000b3', 'access-b3@test.kz');
insert into public.profiles (id, full_name, email, role, active, team) values
  ('00000000-0000-0000-0000-0000000000b2', 'Менеджер Два', 'access-b2@test.kz', 'manager', true, 'sales'),
  ('00000000-0000-0000-0000-0000000000b3', 'Цех', 'access-b3@test.kz', 'manager', true, 'workshop');

-- до этого теста в круге могли быть другие (данные 001–016) — круг только из b1 и b2
update public.profiles set auto_assign = (id in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b2'));
update public.settings set auto_assign_leads = true, shared_pool = true;
-- смены из прошлых тестов закончены: «ночь», на смене никого
update public.shift_days set ended_at = now() where ended_at is null;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false);
end $$;

do $$
declare
  a1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  b1 constant uuid := '00000000-0000-0000-0000-0000000000b1';
  b2 constant uuid := '00000000-0000-0000-0000-0000000000b2';
  v record;
begin
  -- ночь: на смене никого — новая сделка без ответственного ждёт в очереди
  assert app.next_lead_owner() is null, 'никого на смене — круг молчит';

  select * into v from public.svc_create_deal(a1, null, 'Клиент Б1', '+77010000101', null, null, null, null, b1, 'manual', 'new');
  insert into da values ('d_b1', v.deal_id), ('c_b1', v.contact_id);
  select * into v from public.svc_create_deal(a1, null, 'Клиент Б2', '+77010000102', null, null, null, null, b2, 'manual', 'new');
  insert into da values ('d_b2', v.deal_id), ('c_b2', v.contact_id);
  select * into v from public.svc_create_deal(a1, null, 'Общий Б2', '+77010000103', null, null, null, null, b2, 'manual', 'new');
  insert into da values ('d_shared', v.deal_id), ('c_shared', v.contact_id);
  select * into v from public.svc_create_deal(a1, null, 'Новая заявка', '+77010000104', null, null, null, null, null, 'manual', 'new');
  insert into da values ('d_new', v.deal_id), ('c_new', v.contact_id);
  -- клиент без сделок (написал первым, сделку ещё не завели) — ничей
  insert into public.contacts (full_name, phone_e164, source_channel) values ('Без сделок', '+77010000105', 'manual') returning id into v;
  insert into da values ('c_orphan', v.id);

  update public.deals set shared = true where id = (select da.v from da where k = 'd_shared');
  insert into public.notes (deal_id, body, author_id) values ((select da.v from da where k = 'd_b2'), 'заметка Б2', b2);
  insert into public.tasks (deal_id, assignee_id, title, due_at, created_by) values ((select da.v from da where k = 'd_b1'), b1, 'Задача Б1', now() + interval '1 day', b1);

  assert (select owner_id from public.deals where id = (select da.v from da where k = 'd_new')) is null, 'заявка без ответственного';
  assert exists (select 1 from app.lead_queue where deal_id = (select da.v from da where k = 'd_new')), 'заявка в очереди';
  assert not exists (select 1 from app.lead_queue where deal_id = (select da.v from da where k = 'd_b1')), 'с ответственным — не в очереди';
  assert public.svc_distribute_lead_queue() = 0, 'никого на смене — очередь ждёт';
end $$;
reset role;

-- ── Менеджер b1: свои, без ответственного, общие; чужие — нет ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert exists (select 1 from public.deals where id = (select v from da where k = 'd_b1')), 'своя видна';
  assert exists (select 1 from public.deals where id = (select v from da where k = 'd_new')), 'без ответственного видна';
  assert exists (select 1 from public.deals where id = (select v from da where k = 'd_shared')), 'общая видна';
  assert not exists (select 1 from public.deals where id = (select v from da where k = 'd_b2')), 'чужая не видна';
  assert not exists (select 1 from public.deal_board_items where id = (select v from da where k = 'd_b2')), 'чужая не видна и на доске';
  assert (select shared from public.deal_board_items where id = (select v from da where k = 'd_shared')), 'на доске — «общая»';
  assert not exists (select 1 from public.notes where deal_id = (select v from da where k = 'd_b2')), 'заметки чужой сделки не видны';
  assert not exists (select 1 from public.contacts where id = (select v from da where k = 'c_b2')), 'клиент чужой сделки не виден';
  assert exists (select 1 from public.contacts where id = (select v from da where k = 'c_shared')), 'клиент общей сделки виден';
  assert exists (select 1 from public.contacts where id = (select v from da where k = 'c_orphan')), 'клиент без сделок — виден всем';
  assert exists (select 1 from public.tasks where deal_id = (select v from da where k = 'd_b1')), 'задача своей сделки видна';
end $$;

-- ── Менеджер b2: свою общую видит, задачу b1 — нет ──
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert exists (select 1 from public.deals where id = (select v from da where k = 'd_b2')), 'своя видна (b2)';
  assert exists (select 1 from public.notes where deal_id = (select v from da where k = 'd_b2')), 'заметки своей сделки видны';
  assert not exists (select 1 from public.deals where id = (select v from da where k = 'd_b1')), 'сделка b1 не видна b2';
  assert not exists (select 1 from public.tasks where deal_id = (select v from da where k = 'd_b1')), 'задача сделки b1 не видна b2';
end $$;

-- ── Цех и руководитель — все; руководитель без MFA и замерщик — ничего ──
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b3","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin
  assert (select count(*) from public.deals where id in (select v from da where k like 'd\_%')) = 4, 'цех видит все';
  assert exists (select 1 from public.notes where deal_id = (select v from da where k = 'd_b2')), 'цех видит заметки';
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$ begin assert (select count(*) from public.deals where id in (select v from da where k like 'd\_%')) = 4, 'руководитель видит все'; end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin assert (select count(*) from public.deals) = 0, 'руководитель без MFA — ничего'; end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin assert (select count(*) from public.deals) = 0, 'замерщик сделок не видит'; end $$;
reset role;

-- ── Раздача закончена: общая видна только ответственному ──
update public.settings set shared_pool = false;
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin assert not exists (select 1 from public.deals where id = (select v from da where k = 'd_shared')), 'раздача закончена — общей у b1 нет'; end $$;
reset role;
update public.settings set shared_pool = true;

-- ── Галочки «Видит все карточки Цеха / Продаж» (19.11): вся воронка, а не только свои ──
set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false);
end $$;
do $$
declare
  v record;
begin
  assert (select sees_workshop_deals and sees_sales_deals from public.profiles where id = '00000000-0000-0000-0000-0000000000b3'),
    'сотрудник цеха получает обе галочки сам';
  -- вторая сделка b1 остаётся в «Продажах», d_b1 уходит в «Цех» (исходный этап — запомнить и вернуть)
  select * into v from public.svc_create_deal('00000000-0000-0000-0000-0000000000a1', null, 'Продажи Б1', '+77010000106', null, null, null, null,
    '00000000-0000-0000-0000-0000000000b1', 'manual', 'new');
  insert into da values ('d_b1_sales', v.deal_id);
  insert into da select 'stage_b1', stage_id from public.deals where id = (select da.v from da where k = 'd_b1');
  insert into da select 'pipe_b1', pipeline_id from public.deals where id = (select da.v from da where k = 'd_b1');
  perform set_config('app.actor_id', '00000000-0000-0000-0000-0000000000b1', true);
  update public.deals set
    pipeline_id = (select id from public.pipelines where code = 'workshop'),
    stage_id = (select s.id from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.code = 'workshop' and s.code = 'w_new')
  where id = (select da.v from da where k = 'd_b1');
end $$;
reset role;

update public.profiles set sees_workshop_deals = true where id = '00000000-0000-0000-0000-0000000000b2';
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin
  assert exists (select 1 from public.deals where id = (select v from da where k = 'd_b1')), 'галочка «Цех»: чужая сделка цеха видна';
  assert exists (select 1 from public.deal_board_items where id = (select v from da where k = 'd_b1')), 'и на доске';
  assert exists (select 1 from public.tasks where deal_id = (select v from da where k = 'd_b1')), 'и её задачи';
  assert exists (select 1 from public.contacts where id = (select v from da where k = 'c_b1')), 'и клиент';
  assert not exists (select 1 from public.deals where id = (select v from da where k = 'd_b1_sales')), 'чужая сделка продаж — нет';
end $$;
reset role;

update public.profiles set sees_workshop_deals = false, sees_sales_deals = true where id = '00000000-0000-0000-0000-0000000000b2';
set role authenticated;
do $$ begin
  assert exists (select 1 from public.deals where id = (select v from da where k = 'd_b1_sales')), 'галочка «Продажи»: чужая сделка продаж видна';
  assert not exists (select 1 from public.deals where id = (select v from da where k = 'd_b1')), 'сделка цеха — нет';
end $$;
-- замерщику и руководителю без MFA галочки ничего не дают
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin assert (select count(*) from public.deals) = 0, 'замерщик сделок не видит и с галочкой'; end $$;
reset role;
update public.profiles set sees_workshop_deals = true, sees_sales_deals = true where id = '00000000-0000-0000-0000-0000000000c1';
set role authenticated;
do $$ begin assert (select count(*) from public.deals) = 0, 'замерщик сделок не видит и с галочкой'; end $$;
reset role;

-- вернуть как было для следующих проверок
update public.profiles set sees_workshop_deals = false, sees_sales_deals = false
where id in ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000c1');
set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('app.actor_id', '00000000-0000-0000-0000-0000000000b1', true);
  update public.deals set pipeline_id = (select v from da where k = 'pipe_b1'), stage_id = (select v from da where k = 'stage_b1')
  where id = (select da.v from da where k = 'd_b1');
  update public.deals set archived_at = now() where id = (select da.v from da where k = 'd_b1_sales');
end $$;
reset role;

-- ── «Взять эту сделку», смена ответственного, смена, круг, очередь ──
set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false);
end $$;
do $$
declare
  a1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  b1 constant uuid := '00000000-0000-0000-0000-0000000000b1';
  b2 constant uuid := '00000000-0000-0000-0000-0000000000b2';
  v_shared uuid := (select v from da where k = 'd_shared');
  v_b1 uuid := (select v from da where k = 'd_b1');
  v_b2 uuid := (select v from da where k = 'd_b2');
  v_new uuid := (select v from da where k = 'd_new');
  v_owner uuid;
  v_today date := (now() at time zone 'Asia/Almaty')::date;
begin
  -- общую берёт b1: становится его и перестаёт быть общей; второй раз — «уже взял»
  perform public.svc_take_deal(b1, v_shared);
  assert (select owner_id = b1 and not shared from public.deals where id = v_shared), 'взял общую';
  begin
    perform public.svc_take_deal(b2, v_shared);
    raise exception 'взял чужую';
  exception when raise_exception then
    if sqlerrm <> 'already_taken' then raise; end if;
  end;
  -- обычную чужую сделку взять нельзя
  begin
    perform public.svc_take_deal(b1, v_b2);
    raise exception 'взял не общую';
  exception when raise_exception then
    if sqlerrm <> 'already_taken' then raise; end if;
  end;

  -- руководитель передал сделку b1 → b2: открытые задачи b1 по ней — тоже b2
  update public.deals set owner_id = b2 where id = v_b1;
  assert (select assignee_id from public.tasks where deal_id = v_b1 and title = 'Задача Б1') = b2, 'задача ушла новому ответственному';

  -- смена: «Начать смену» — на смене до «Закончить» или полуночи (правила дня — без выходных, доля 50%, ждём 30 минут)
  update public.settings set work_days = '{1,2,3,4,5,6,7}', late_lead_share = 50, shift_grace_minutes = 30;
  assert not app.on_shift(b1) and not app.on_shift(b2), 'до начала смены — никого';
  assert public.svc_set_shift(b1, b1, true), 'b1 начал смену';
  assert app.on_shift(b1) and not app.on_shift(b2), 'на смене только b1';
  assert (select count(*) from public.shift_days where profile_id = b1 and day = v_today) = 1, 'один день — одна строка';
  begin
    perform public.svc_set_shift(b1, b2, true);
    raise exception 'менеджер начал чужую смену';
  exception when insufficient_privilege then null;
  end;

  -- круг: только тот, кто на смене
  update app.lead_rotation set day = null, day_count = 0;
  for i in 1..3 loop
    assert app.next_lead_owner() = b1, 'круг выдаёт только тем, кто на смене';
  end loop;
  -- руководитель начал смену за b2; оба вовремя: b2 догоняет (у b1 уже 3 за сегодня), дальше — по очереди
  perform public.svc_set_shift(a1, b2, true);
  update public.shift_days set late = false where day = v_today and profile_id in (b1, b2);
  for i in 1..3 loop
    assert app.next_lead_owner() = b2, 'пришёл позже — догоняет до поровну: ' || i;
  end loop;
  v_owner := app.next_lead_owner();
  assert v_owner = b1, 'поровну — дольше всех без заявки';
  assert app.next_lead_owner() = b2, 'дальше — по очереди';

  -- b2 опоздал: за день ему половина того, что b1 (из 6 заявок — 4 и 2)
  update public.shift_days set late = true where day = v_today and profile_id = b2;
  update app.lead_rotation set day = null, day_count = 0;
  for i in 1..6 loop
    perform app.next_lead_owner();
  end loop;
  assert (select day_count from app.lead_rotation where profile_id = b1) = 4
     and (select day_count from app.lead_rotation where profile_id = b2) = 2, 'опоздавшему — половина';

  -- закончил смену — вне круга; снова начал — опоздание то же, время начала дня не меняется
  assert not public.svc_set_shift(b2, b2, false), 'b2 закончил смену';
  assert app.next_lead_owner() = b1, 'закончил смену — вне круга';
  assert public.svc_set_shift(b2, b2, true), 'b2 снова на смене';
  assert (select late and resumed_at is not null and started_at <= resumed_at and ended_at is null from public.shift_days where profile_id = b2 and day = v_today),
    'вернулся — опоздание и начало дня прежние';
  perform public.svc_set_shift(b2, b2, false);
  assert exists (select 1 from public.audit_log where table_name = 'shift_days' and action = 'update' and 'ended_at' = any (changed_fields)), 'смены — в журнале';

  -- ночная очередь ждёт опоздавших до 9:30
  assert not app.lead_queue_open((v_today + time '09:29') at time zone 'Asia/Almaty'), 'до 9:30 очередь ждёт';
  assert app.lead_queue_open((v_today + time '09:30') at time zone 'Asia/Almaty'), 'с 9:30 — раздаётся';
  update public.settings set work_days = '{}'::smallint[] || (select array_agg(d) from generate_series(1, 7) d
    where d <> extract(isodow from (now() at time zone 'Asia/Almaty'))::int)::smallint[];
  assert app.lead_queue_open((v_today + time '07:00') at time zone 'Asia/Almaty'), 'в выходной — не ждёт';
  update public.settings set work_days = '{1,2,3,4,5,6,7}';

  -- очередь: кто-то на смене — ночные заявки раздаются сразу (раздаёт крон: запрос от системы, без сотрудника,
  -- как createAdminClient({ actorId: null }) в /api/cron/reminders); в очереди могут быть и заявки из прошлых тестов
  perform set_config('request.headers', '{"x-actor-kind":"system"}', false);
  assert public.svc_distribute_lead_queue((v_today + time '09:10') at time zone 'Asia/Almaty') = 0, 'в 9:10 очередь ещё ждёт';
  assert (select owner_id is null from public.deals where id = v_new), 'ждёт без ответственного';
  assert public.svc_distribute_lead_queue((v_today + time '10:00') at time zone 'Asia/Almaty') >= 1, 'ночная заявка раздана';
  assert (select owner_id from public.deals where id = v_new) = b1, 'досталась тому, кто на смене';
  assert not exists (select 1 from app.lead_queue where deal_id = v_new), 'очередь пуста';
  assert exists (select 1 from public.notifications where user_id = b1 and kind = 'lead_assigned' and deal_id = v_new), 'уведомление «Новая заявка»';
end $$;
reset role;

-- менеджер сам писать в таблицы смен и сделок не может
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  begin
    update public.shift_days set late = false where profile_id = '00000000-0000-0000-0000-0000000000b1';
    raise exception 'менеджер правит смену напрямую';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.shift_days (profile_id, day, started_at, late) values ('00000000-0000-0000-0000-0000000000b1', current_date + 1, now(), false);
    raise exception 'менеджер пишет смену напрямую';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.svc_take_deal('00000000-0000-0000-0000-0000000000b1', (select v from da where k = 'd_b2'));
    raise exception 'менеджер вызывает служебную функцию';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- вернуть круг как был для следующих тестов
update public.profiles set auto_assign = false where id in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b2');

select 'deal access: ok' as result;
