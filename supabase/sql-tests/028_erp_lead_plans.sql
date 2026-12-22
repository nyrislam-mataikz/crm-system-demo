-- План лидов (21.11): показатели «полученные лиды» и «лиды с предоплатой», общий план на всех менеджеров с делением
-- поровну, свой план менеджеру заменяет долю (остаток — остальным), менеджер видит только свою долю.
-- Данные 001–027: a1 (руководитель). Здесь три своих менеджера m1–m3 в круге заявок; остальные из круга выведены.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000002801', 'lp-1@test.kz'),
  ('00000000-0000-0000-0000-000000002802', 'lp-2@test.kz'),
  ('00000000-0000-0000-0000-000000002803', 'lp-3@test.kz');
update public.profiles set auto_assign = false;
insert into public.profiles (id, full_name, email, role, active, team, auto_assign) values
  ('00000000-0000-0000-0000-000000002801', 'План Один', 'lp-1@test.kz', 'manager', true, 'sales', true),
  ('00000000-0000-0000-0000-000000002802', 'План Два', 'lp-2@test.kz', 'manager', true, 'sales', true),
  ('00000000-0000-0000-0000-000000002803', 'План Три', 'lp-3@test.kz', 'manager', true, 'sales', true);

create temp table lp (k text primary key, v uuid);
grant all on lp to authenticated, service_role;

-- лиды m1 за этот месяц: 3 новых + 1 повторный (не считается); сделка m1 с первой предоплатой в этом месяце
do $$
declare
  m1 constant uuid := '00000000-0000-0000-0000-000000002801';
  v_contact uuid;
  v_deal uuid;
begin
  insert into public.contacts (full_name, phone_e164) values ('Лид План', '+77019992801') returning id into v_contact;
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, source_channel)
  values (v_contact, m1, (select id from public.pipelines where code = 'sales'),
          (select s.id from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.code = 'sales' and s.code = 'new'), 'manual')
  returning id into v_deal;
  insert into lp values ('deal', v_deal);
  insert into public.lead_assignments (deal_id, profile_id, via) values
    (v_deal, m1, 'rotation'), (v_deal, m1, 'queue'), (v_deal, m1, 'call'), (v_deal, m1, 'returning');
  insert into public.deal_payments (deal_id, kind, amount, method, paid_on, idempotency_key, created_by)
  values (v_deal, 'prepayment', 50000, 'cash', (now() at time zone 'Asia/Almaty')::date, gen_random_uuid(), m1);
  insert into public.erp_plans (scope, employee_id, period_month, metric, target, tiers, created_by)
  values ('sales_team', null, date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date, 'leads_received', 300,
          '[{"threshold_percent": 1, "reward_kind": "fixed", "reward_value": 10000}]', '00000000-0000-0000-0000-0000000000a1')
  returning id into v_deal;
  insert into lp values ('team', v_deal);
end $$;

-- ── руководитель: доли, показатели, общий план ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$
declare
  m1 constant uuid := '00000000-0000-0000-0000-000000002801';
  v_cur date := date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date;
  v_end date := (date_trunc('month', (now() at time zone 'Asia/Almaty')::date) + interval '1 month' - interval '1 day')::date;
  v_team uuid := (select v from lp where k = 'team');
  pr jsonb;
begin
  assert public.rpt_erp_metric('leads_received', null, m1, v_cur, v_end) = 3, 'полученные лиды: повторный не считается';
  assert public.rpt_erp_metric('leads_prepaid', null, m1, v_cur, v_end) = 1, 'лиды с предоплатой';
  assert app.erp_team_share(v_team, m1) = 100, '300 на троих — по 100';
  pr := public.rpt_erp_plan_progress(m1, v_cur);
  assert jsonb_array_length(pr) = 1 and (pr -> 0 ->> 'shared')::boolean and (pr -> 0 ->> 'target')::numeric = 100
     and (pr -> 0 ->> 'team_target')::numeric = 300 and (pr -> 0 ->> 'achieved')::numeric = 3, 'доля m1 в «плане» с прогрессом: ' || pr::text;
  assert ((pr -> 0 -> 'reached') ->> 'bonus')::numeric = 10000, 'ступень из общего плана';
end $$;
reset role;

-- свой план m2 (60) — остаток 240 делится между m1 и m3 по 120
insert into public.erp_plans (scope, employee_id, period_month, metric, target, created_by)
values ('employee', '00000000-0000-0000-0000-000000002802', date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date, 'leads_received', 60, '00000000-0000-0000-0000-0000000000a1');

set role authenticated;
do $$
declare
  v_team uuid := (select v from lp where k = 'team');
  v_cur date := date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date;
  tp jsonb;
  pr jsonb;
begin
  assert app.erp_team_share(v_team, '00000000-0000-0000-0000-000000002801') = 120, 'остаток — остальным';
  assert app.erp_team_share(v_team, '00000000-0000-0000-0000-000000002802') is null, 'у кого свой план — доли нет';
  pr := public.rpt_erp_plan_progress('00000000-0000-0000-0000-000000002802', v_cur);
  assert jsonb_array_length(pr) = 1 and not (pr -> 0 ->> 'shared')::boolean and (pr -> 0 ->> 'target')::numeric = 60, 'у m2 — свой план';
  tp := public.rpt_erp_team_plans(v_cur);
  assert jsonb_array_length(tp) = 1 and (tp -> 0 ->> 'achieved')::numeric >= 3, 'общий план с итогом по компании';
  assert jsonb_array_length(tp -> 0 -> 'members') = 3, 'трое в плане';
  assert (select (m ->> 'own')::boolean and (m ->> 'target')::numeric = 60 from jsonb_array_elements(tp -> 0 -> 'members') m
          where m ->> 'id' = '00000000-0000-0000-0000-000000002802'), 'm2 — свой план 60';
end $$;

-- ── менеджер m1: видит общий план и свою долю, чужую — нет ──
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000002801","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
declare
  v_team uuid := (select v from lp where k = 'team');
  pr jsonb;
begin
  assert exists (select 1 from public.erp_plans where id = v_team), 'общий план виден менеджеру';
  assert not exists (select 1 from public.erp_plans where employee_id = '00000000-0000-0000-0000-000000002802'), 'чужой план не виден';
  pr := public.rpt_erp_plan_progress('00000000-0000-0000-0000-000000002801', date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date);
  assert (pr -> 0 ->> 'target')::numeric = 120, 'своя доля посчитана с учётом чужого плана, которого он не видит';
  assert app.erp_team_share(v_team, '00000000-0000-0000-0000-000000002803') is null, 'чужую долю не узнать';
  begin
    perform public.rpt_erp_team_plans(date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date);
    raise exception 'менеджер видит общие планы целиком';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- общий план — только по лидам
do $$
begin
  insert into public.erp_plans (scope, employee_id, period_month, metric, target, created_by)
  values ('sales_team', null, date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date, 'payments', 1000, '00000000-0000-0000-0000-0000000000a1');
  raise exception 'общий план по деньгам';
exception when check_violation then null;
end $$;

update public.profiles set auto_assign = false where id in ('00000000-0000-0000-0000-000000002801', '00000000-0000-0000-0000-000000002802', '00000000-0000-0000-0000-000000002803');

select 'erp lead plans: ok' as result;
