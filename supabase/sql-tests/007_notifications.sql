-- Тесты напоминаний: правила срабатывают в своё время, повторный запуск не дублирует, видно только своё.
-- Сотрудники a1 (руководитель), b1 (менеджер), c1 (замерщик) — из 001.

set role service_role;
do $$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user"}', false);
end $$;

create temp table nt (k text primary key, v uuid);
grant all on nt to service_role, authenticated;

do $$
declare
  r record;
  p record;
  n1 int;
  n2 int;
  v_m uuid;
  v_ver int;
  v_work timestamptz;
begin
  -- сделка менеджера b1 с предоплатой сегодня → замер ждёт назначения
  select * into r from public.svc_create_deal('00000000-0000-0000-0000-0000000000b1', null, 'Динара', '+77015554433',
    'Двери', 500000, 'Алматы', 'ул. Байтурсынова, 1', '00000000-0000-0000-0000-0000000000b1', 'manual', 'new');
  select * into p from public.svc_record_payment('00000000-0000-0000-0000-0000000000b1', r.deal_id, 'prepayment', 350000, 'kaspi',
    (now() at time zone 'Asia/Almaty')::date, null, gen_random_uuid());
  v_m := p.measurement_id;
  insert into nt values ('deal', r.deal_id), ('m', v_m);

  -- R1: сразу — ответственному b1
  n1 := public.svc_generate_reminders(now() + interval '1 minute');
  assert exists (select 1 from public.notifications where measurement_id = v_m and kind = 'measurement_assign'
                 and user_id = '00000000-0000-0000-0000-0000000000b1' and dedupe_key like 'r1:%'), 'R1 менеджеру';
  n2 := public.svc_generate_reminders(now() + interval '2 minute');
  assert (select count(*) from public.notifications where measurement_id = v_m and dedupe_key like 'r1:%') = 1, 'повторный запуск — без дублей';

  -- R2: через 2+ часа в рабочее время
  v_work := (date_trunc('day', now() at time zone 'Asia/Almaty') + interval '1 day 11 hours') at time zone 'Asia/Almaty';
  while extract(isodow from v_work at time zone 'Asia/Almaty') = 7 loop v_work := v_work + interval '1 day'; end loop;
  perform public.svc_generate_reminders(v_work);
  assert exists (select 1 from public.notifications where measurement_id = v_m and dedupe_key like 'r2:%'), 'R2 — не назначен 2 часа';

  -- R4: срок прошёл — в 10:00 каждый день
  update public.measurements set due_on = (now() at time zone 'Asia/Almaty')::date - 1 where id = v_m;
  perform public.svc_generate_reminders(((now() at time zone 'Asia/Almaty')::date + time '10:05') at time zone 'Asia/Almaty');
  assert exists (select 1 from public.notifications where measurement_id = v_m and kind = 'measurement_overdue'), 'R4 — просрочен';

  -- R5: назначили замерщика на завтра → ему «новый замер», вечером накануне — «завтра замер»
  select version into v_ver from public.measurements where id = v_m;
  perform public.svc_schedule_measurement('00000000-0000-0000-0000-0000000000b1', v_m, v_ver, '00000000-0000-0000-0000-0000000000c1',
    ((now() at time zone 'Asia/Almaty')::date + 1 + time '11:00') at time zone 'Asia/Almaty', 60, null, 'Клиент просил позже');
  perform public.svc_generate_reminders(now() + interval '1 minute');
  assert exists (select 1 from public.notifications where measurement_id = v_m and kind = 'visit_scheduled'
                 and user_id = '00000000-0000-0000-0000-0000000000c1'), 'R5 — замерщику о назначении';
  perform public.svc_generate_reminders(((now() at time zone 'Asia/Almaty')::date + time '19:10') at time zone 'Asia/Almaty');
  assert exists (select 1 from public.notifications where measurement_id = v_m and kind = 'visit_soon'), 'R5 — накануне вечером';
  assert not exists (select 1 from public.notifications where measurement_id = v_m and kind = 'visit_not_marked'), 'R6 ещё рано';

  -- R6: визит прошёл 3+ часа назад, не отмечен
  perform public.svc_generate_reminders(((now() at time zone 'Asia/Almaty')::date + 1 + time '15:30') at time zone 'Asia/Almaty');
  assert exists (select 1 from public.notifications where measurement_id = v_m and kind = 'visit_not_marked'
                 and user_id = '00000000-0000-0000-0000-0000000000c1'), 'R6 — замерщику';

  -- R7: задача через 10 минут
  insert into public.tasks (deal_id, assignee_id, title, due_at, created_by)
  values (r.deal_id, '00000000-0000-0000-0000-0000000000b1', 'Позвонить Динаре', now() + interval '10 minutes', '00000000-0000-0000-0000-0000000000b1');
  perform public.svc_generate_reminders(now());
  assert exists (select 1 from public.notifications where kind = 'task_soon' and user_id = '00000000-0000-0000-0000-0000000000b1'), 'R7 — задача скоро';

  -- прочитано: только свои
  assert public.svc_mark_notifications_read('00000000-0000-0000-0000-0000000000c1', null) >= 2, 'замерщик прочитал свои';
  assert exists (select 1 from public.notifications where user_id = '00000000-0000-0000-0000-0000000000b1' and read_at is null), 'чужие не тронуты';
end $$;

do $$ begin perform set_config('request.headers', '', false); end $$;
reset role;

-- ── RLS: каждый видит только свои ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.notifications where user_id <> '00000000-0000-0000-0000-0000000000c1') = 0, 'чужие не видны';
  assert (select count(*) from public.notifications) >= 2, 'свои видны';
  begin
    perform public.svc_generate_reminders(now());
    raise exception 'клиент не должен вызывать генератор';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.notifications set read_at = now();
    raise exception 'клиент не пишет';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'notifications: ok' as result;
