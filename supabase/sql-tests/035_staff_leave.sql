-- Сотрудник ушёл или на больничном (08.12):
--  • деньги и успешные сделки — тому, кто вёл сделку в тот момент: передача сделки не уносит их к новому ответственному;
--    до 01.12.2026 — тому, кто вёл сделку на 01.12;
--  • передача пачкой (svc_transfer_deals): задачи уходят со сделкой, новому ответственному — одно уведомление;
--  • отключённый остаётся в «Зарплате», KPI и общем плане лидов за месяц ухода и раньше; дату отключения ставит база;
--  • сервер (закрытие месяца) получает долю общего плана; показатели менеджеру — только свои.
-- Данные 001–034: a1 (руководитель). Здесь свои менеджеры: f1 уходит, f2 принимает сделки; остальные выведены из круга.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000003501', 'leave-1@test.kz'),
  ('00000000-0000-0000-0000-000000003502', 'leave-2@test.kz');
update public.profiles set auto_assign = false;
insert into public.profiles (id, full_name, email, role, active, team, auto_assign) values
  ('00000000-0000-0000-0000-000000003501', 'Уходящий Менеджер', 'leave-1@test.kz', 'manager', true, 'sales', true),
  ('00000000-0000-0000-0000-000000003502', 'Замена Менеджер', 'leave-2@test.kz', 'manager', true, 'sales', true);

create temp table lv (k text primary key, v uuid);
grant all on lv to authenticated, service_role;

-- сделки f1 (как postgres: даты оплат и события ленты задаются явно)
do $$
declare
  f1 constant uuid := '00000000-0000-0000-0000-000000003501';
  f2 constant uuid := '00000000-0000-0000-0000-000000003502';
  a1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  v_pipe uuid := (select id from public.pipelines where code = 'sales');
  v_new uuid;
  v_won uuid;
  v_contact uuid;
  d uuid;
begin
  select id into v_new from public.pipeline_stages where pipeline_id = v_pipe and code = 'new';
  select id into v_won from public.pipeline_stages where pipeline_id = v_pipe and kind = 'won' order by sort limit 1;
  insert into public.contacts (full_name, phone_e164) values ('Клиент Уход', '+77019993501') returning id into v_contact;

  -- D1: у f1, доплата 02.12.2026 300 000; открытая задача f1
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount) values (v_contact, f1, v_pipe, v_new, 300000) returning id into d;
  insert into lv values ('d1', d);
  insert into public.deal_payments (deal_id, kind, amount, method, paid_on, idempotency_key, created_by)
  values (d, 'balance', 300000, 'cash', date '2026-12-02', gen_random_uuid(), f1);
  insert into public.tasks (deal_id, assignee_id, title, due_at, created_by) values (d, f1, 'Позвонить клиенту', now() + interval '1 day', a1);

  -- D2: до 01.12 12:00 вёл f2, потом f1. Предоплата 01.12, внесена в 10:00 — f2; доплата 03.12 — f1
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount) values (v_contact, f1, v_pipe, v_new, 150000) returning id into d;
  insert into lv values ('d2', d);
  insert into public.deal_events (deal_id, occurred_at, actor_id, actor_kind, kind, payload)
  values (d, timestamptz '2026-12-01 12:00+05', a1, 'user', 'owner_changed', jsonb_build_object('from', f2, 'to', f1));
  insert into public.deal_payments (deal_id, kind, amount, method, paid_on, idempotency_key, created_by, created_at)
  values (d, 'prepayment', 100000, 'cash', date '2026-12-01', gen_random_uuid(), f2, timestamptz '2026-12-01 10:00+05');
  insert into public.deal_payments (deal_id, kind, amount, method, paid_on, idempotency_key, created_by)
  values (d, 'balance', 50000, 'kaspi', date '2026-12-03', gen_random_uuid(), f1);

  -- D3: у f1, предоплата 15.05.2025 — до начала истории (засчитана тому, кто вёл сделку на 01.12.2026)
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount) values (v_contact, f1, v_pipe, v_new, 70000) returning id into d;
  insert into lv values ('d3', d);
  insert into public.deal_payments (deal_id, kind, amount, method, paid_on, idempotency_key, created_by)
  values (d, 'prepayment', 70000, 'cash', date '2025-05-15', gen_random_uuid(), f1);

  -- D4: успешная сделка f1, закрыта 04.12.2026 (как перенос: без проверок этапа)
  perform set_config('app.import_mode', 'on', true);
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount, doors_count, closed_at)
  values (v_contact, f1, v_pipe, v_won, 400000, 2, timestamptz '2026-12-04 12:00+05') returning id into d;
  perform set_config('app.import_mode', '', true);
  insert into lv values ('d4', d);

  -- оклад и процент f1 (для «Зарплаты» после отключения)
  insert into public.erp_compensation (employee_id, effective_from, base_salary, commission_percent, commission_basis, created_by)
  values (f1, date '2026-11-01', 100000, 5, 'payments', a1);
  -- общий план лидов: прошлый месяц и следующий (участники — f1 и f2)
  insert into public.erp_plans (scope, employee_id, period_month, metric, target, tiers, created_by)
  values ('sales_team', null, (date_trunc('month', (now() at time zone 'Asia/Almaty')::date) - interval '1 month')::date, 'leads_received', 300,
          '[{"threshold_percent": 1, "reward_kind": "fixed", "reward_value": 10000}]', a1)
  returning id into d;
  insert into lv values ('team_prev', d);
  insert into public.erp_plans (scope, employee_id, period_month, metric, target, tiers, created_by)
  values ('sales_team', null, (date_trunc('month', (now() at time zone 'Asia/Almaty')::date) + interval '1 month')::date, 'leads_received', 300,
          '[{"threshold_percent": 1, "reward_kind": "fixed", "reward_value": 10000}]', a1)
  returning id into d;
  insert into lv values ('team_next', d);
end $$;

-- ── до передачи: руководитель видит заслуги по истории ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$
declare
  f1 constant uuid := '00000000-0000-0000-0000-000000003501';
  f2 constant uuid := '00000000-0000-0000-0000-000000003502';
begin
  assert public.rpt_erp_metric('payments', null, f1, date '2026-12-01', date '2026-12-31') = 350000, 'f1: 300 000 (D1) + 50 000 (D2 после 01.12 12:00)';
  assert public.rpt_erp_metric('payments', null, f2, date '2026-12-01', date '2026-12-31') = 100000, 'f2: предоплата D2 до передачи';
  assert public.rpt_erp_metric('leads_prepaid', null, f2, date '2026-12-01', date '2026-12-31') = 1, 'f2: лид с предоплатой D2';
  assert public.rpt_erp_metric('leads_prepaid', null, f1, date '2026-12-01', date '2026-12-31') = 0, 'f1: первая предоплата D2 не его';
  assert public.rpt_erp_metric('deals_won', null, f1, date '2026-12-01', date '2026-12-31') = 1, 'f1: успешная D4';
  assert public.rpt_erp_metric('payments', null, f1, date '2025-05-01', date '2025-05-31') = 70000, 'f1: май 2025';
end $$;

-- ── передача: все открытые сделки f1 → f2, потом успешная D4 отдельно ──
reset role;
set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false);
end $$;
do $$
declare
  f1 constant uuid := '00000000-0000-0000-0000-000000003501';
  f2 constant uuid := '00000000-0000-0000-0000-000000003502';
  a1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  n int;
begin
  -- кому передать: только активному сотруднику продаж/руководителю, не тому же
  begin
    perform public.svc_transfer_deals(a1, null, f1, f1);
    raise exception 'передача самому себе';
  exception when raise_exception then
    if sqlerrm not in ('guard:transfer_same') then raise; end if;
  end;
  begin
    perform public.svc_transfer_deals(a1, null, f1, '00000000-0000-0000-0000-00000000dead');
    raise exception 'передача несуществующему';
  exception when raise_exception then
    if sqlerrm <> 'guard:transfer_target' then raise; end if;
  end;
  begin
    perform public.svc_transfer_deals(a1, null, null, f2);
    raise exception 'ни сделок, ни сотрудника';
  exception when invalid_parameter_value then null;
  end;

  n := public.svc_transfer_deals(a1, null, f1, f2);
  assert n = 3, format('открытые D1–D3 переданы (получено %s)', n);
  assert (select count(*) from public.deals where owner_id = f1 and archived_at is null) = 1, 'у f1 осталась только успешная D4';
  n := public.svc_transfer_deals(a1, array[(select v from lv where k = 'd4'), (select v from lv where k = 'd1')], null, f2);
  assert n = 1, 'выбранные: D4 передана, D1 уже у f2 — пропущена';
  assert (select shared from public.deals where id = (select v from lv where k = 'd1')) = false, 'сделка больше не общая';
  assert (select assignee_id from public.tasks where deal_id = (select v from lv where k = 'd1') and status = 'open') = f2, 'открытая задача ушла к f2';
end $$;

reset role;
do $$
declare
  f2 constant uuid := '00000000-0000-0000-0000-000000003502';
begin
  assert (select count(*) from public.notifications where user_id = f2 and title like 'Вам передали сделку №%') = 0, 'по сделке — ни одного уведомления';
  assert (select count(*) from public.notifications where user_id = f2 and title like 'Вам передали сделки:%') = 2, 'одно общее уведомление на каждую передачу';
  assert (select body from public.notifications where user_id = f2 and title = 'Вам передали сделки: 3') = 'Сделки сотрудника Уходящий Менеджер', 'чьи сделки';
  assert (select count(*) from public.deal_events where deal_id = (select v from lv where k = 'd1') and kind = 'owner_changed') = 1, 'смена ответственного — в ленте сделки';
end $$;

-- ── после передачи: прошлое осталось за f1; отключение ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$
declare
  f1 constant uuid := '00000000-0000-0000-0000-000000003501';
  f2 constant uuid := '00000000-0000-0000-0000-000000003502';
  b jsonb;
  f jsonb;
  s jsonb;
begin
  assert public.rpt_erp_metric('payments', null, f1, date '2026-12-01', date '2026-12-31') = 350000, 'f1: деньги остались за ним';
  assert public.rpt_erp_metric('payments', null, f2, date '2026-12-01', date '2026-12-31') = 100000, 'f2: чужие деньги не пришли';
  assert public.rpt_erp_metric('deals_won', null, f1, date '2026-12-01', date '2026-12-31') = 1, 'f1: успешная сделка осталась за ним';
  assert public.rpt_erp_metric('revenue_won', null, f1, date '2026-12-01', date '2026-12-31') = 400000, 'f1: выручка';
  assert public.rpt_erp_metric('doors_sold', null, f1, date '2026-12-01', date '2026-12-31') = 2, 'f1: двери';
  assert public.rpt_erp_metric('deals_won', null, f2, date '2026-12-01', date '2026-12-31') = 0, 'f2: чужая успешная не пришла';
  assert public.rpt_erp_metric('payments', null, f1, date '2025-05-01', date '2025-05-31') = 70000, 'f1: май 2025 — за тем, кто вёл на 01.12.2026';

  -- расшифровка: строки f1, «сейчас у» — f2
  b := public.rpt_erp_breakdown(f1, date '2026-12-01', date '2026-12-31');
  assert (b -> 'cash' ->> 'total')::numeric = 350000 and (b -> 'cash' ->> 'count')::int = 2, 'расшифровка f1: две оплаты';
  assert (select bool_and(r ->> 'owner' = 'Уходящий Менеджер' and r ->> 'owner_now' = 'Замена Менеджер') from jsonb_array_elements(b -> 'cash' -> 'rows') r), 'строки: вёл f1, сейчас у f2';
  assert (b -> 'won' ->> 'count')::int = 1 and b -> 'won' -> 'rows' -> 0 ->> 'owner_now' = 'Замена Менеджер', 'успешная — сейчас у f2';
  b := public.rpt_erp_breakdown(f2, date '2026-12-01', date '2026-12-31');
  assert (b -> 'cash' ->> 'total')::numeric = 100000 and (b -> 'prepaid' ->> 'count')::int = 1, 'расшифровка f2: предоплата D2';
  assert b -> 'cash' -> 'rows' -> 0 -> 'owner_now' = 'null'::jsonb, 'D2 у f2 — «сейчас у» не нужно';

  -- финансы по менеджерам — так же
  f := public.rpt_erp_finance(date '2026-12-01', date '2026-12-31');
  assert (select (m ->> 'payments')::numeric from jsonb_array_elements(f -> 'managers') m where m ->> 'id' = f1::text) = 350000, 'финансы: f1';
  assert (select (m ->> 'deals_won')::numeric from jsonb_array_elements(f -> 'managers') m where m ->> 'id' = f1::text) = 1, 'финансы: успешная f1';
  assert (select (m ->> 'payments')::numeric from jsonb_array_elements(f -> 'managers') m where m ->> 'id' = f2::text) = 100000, 'финансы: f2';

  -- отчёт CRM «Продажи»: продажа D1 и D2 по первой оплате, деньги — по дню оплаты
  s := public.rpt_sales(timestamptz '2026-12-01 00:00+05', timestamptz '2027-01-01 00:00+05', f1);
  assert (s -> 'totals' ->> 'received')::numeric = 350000, 'продажи f1: поступило';
  assert (s -> 'totals' ->> 'sales')::int = 1, 'продажи f1: D1 (D2 продал f2)';
  s := public.rpt_sales(timestamptz '2026-12-01 00:00+05', timestamptz '2027-01-01 00:00+05', f2);
  assert (s -> 'totals' ->> 'received')::numeric = 100000 and (s -> 'totals' ->> 'sales')::int = 1, 'продажи f2: D2';
end $$;

-- отключение: дату ставит база, вручную не меняется
reset role;
update public.profiles set active = false where id = '00000000-0000-0000-0000-000000003501';
do $$
declare
  v timestamptz := (select deactivated_at from public.profiles where id = '00000000-0000-0000-0000-000000003501');
begin
  assert v is not null and v > now() - interval '1 minute', 'дата отключения поставлена';
  update public.profiles set deactivated_at = timestamptz '2020-01-01 00:00+05' where id = '00000000-0000-0000-0000-000000003501';
  assert (select deactivated_at from public.profiles where id = '00000000-0000-0000-0000-000000003501') = v, 'дату вручную не поменять';
end $$;

set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$
declare
  f1 constant uuid := '00000000-0000-0000-0000-000000003501';
  f2 constant uuid := '00000000-0000-0000-0000-000000003502';
  v_cm date := date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date;
  v_nm date := (date_trunc('month', (now() at time zone 'Asia/Almaty')::date) + interval '1 month')::date;
  p jsonb;
  t jsonb;
begin
  -- «Зарплата»: за месяц ухода — есть (с датой отключения), за следующий — нет
  p := public.rpt_erp_payroll(v_cm);
  assert (select count(*) from jsonb_array_elements(p) x where x ->> 'id' = f1::text and x ->> 'active' = 'false') = 1, 'зарплата: отключённый в месяце ухода';
  assert (select x ->> 'deactivated_on' from jsonb_array_elements(p) x where x ->> 'id' = f1::text) = to_char(now() at time zone 'Asia/Almaty', 'YYYY-MM-DD'), 'дата отключения';
  assert (select (x -> 'calc' ->> 'base_salary')::numeric from jsonb_array_elements(p) x where x ->> 'id' = f1::text) = 100000, 'оклад в расчёте';
  p := public.rpt_erp_payroll(v_nm);
  assert (select count(*) from jsonb_array_elements(p) x where x ->> 'id' = f1::text) = 0, 'зарплата: следующий месяц — без него';
  -- KPI: месяц ухода — есть
  assert (select count(*) from jsonb_array_elements(public.rpt_erp_kpi(v_cm)) x where x ->> 'id' = f1::text) = 1, 'KPI: отключённый в месяце ухода';
  -- финансы: оклад отключённого — в зарплате месяца ухода
  assert (public.rpt_erp_finance(v_cm, (v_nm - 1)) -> 'payroll' ->> 'estimated')::numeric >= 100000, 'финансы: зарплата отключённого учтена';

  -- общий план: прошлый месяц — по-прежнему 150/150 (доля f2 не выросла задним числом), следующий — 300 у f2
  t := public.rpt_erp_team_plans((v_cm - interval '1 month')::date);
  assert (select (m ->> 'target')::numeric from jsonb_array_elements(t -> 0 -> 'members') m where m ->> 'id' = f2::text) = 150, 'прошлый месяц: доля f2 — 150';
  assert (select (m ->> 'target')::numeric from jsonb_array_elements(t -> 0 -> 'members') m where m ->> 'id' = f1::text) = 150, 'прошлый месяц: f1 — участник';
  assert (select m ->> 'active' from jsonb_array_elements(t -> 0 -> 'members') m where m ->> 'id' = f1::text) = 'false', 'отмечен отключённым';
  t := public.rpt_erp_team_plans(v_nm);
  assert jsonb_array_length(t -> 0 -> 'members') = 1 and (t -> 0 -> 'members' -> 0 ->> 'target')::numeric = 300, 'следующий месяц: только f2';
end $$;

-- сервер (закрытие месяца) видит долю общего плана; менеджер — только свои показатели
reset role;
set role service_role;
do $$ begin perform set_config('request.jwt.claims', '{"role":"service_role"}', false); end $$;
do $$
declare
  f2 constant uuid := '00000000-0000-0000-0000-000000003502';
  v_pm date := (date_trunc('month', (now() at time zone 'Asia/Almaty')::date) - interval '1 month')::date;
begin
  assert (select count(*) from jsonb_array_elements(public.rpt_erp_plan_progress(f2, v_pm)) x where (x ->> 'shared')::boolean) = 1, 'сервер: доля общего плана в расчёте';
  assert public.rpt_erp_metric('payments', null, f2, date '2026-12-01', date '2026-12-31') = 100000, 'сервер: показатель';
end $$;

reset role;
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000003502","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
declare
  f1 constant uuid := '00000000-0000-0000-0000-000000003501';
  f2 constant uuid := '00000000-0000-0000-0000-000000003502';
begin
  assert public.rpt_erp_metric('payments', null, f2, date '2026-12-01', date '2026-12-31') = 100000, 'менеджер: свои деньги (D2 видна ему и так)';
  begin
    perform public.rpt_erp_metric('payments', null, f1, date '2026-12-01', date '2026-12-31');
    raise exception 'менеджер увидел чужой показатель';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.rpt_erp_metric('leads_received', null, null, date '2026-12-01', date '2026-12-31');
    raise exception 'менеджер увидел показатель всей компании';
  exception when insufficient_privilege then null;
  end;
  -- передать сделки менеджер не может
  begin
    perform public.svc_transfer_deals(f2, null, f1, f2);
    raise exception 'менеджер вызвал передачу';
  exception when insufficient_privilege then null;
  end;
end $$;

-- снова включили — даты отключения нет
reset role;
update public.profiles set active = true where id = '00000000-0000-0000-0000-000000003501';
do $$ begin
  assert (select deactivated_at from public.profiles where id = '00000000-0000-0000-0000-000000003501') is null, 'включили — даты нет';
end $$;
update public.profiles set active = false where id = '00000000-0000-0000-0000-000000003501';

select 'staff leave: ok' as result;
