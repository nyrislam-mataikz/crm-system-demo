-- Тесты отчётов (рабочий стол, аналитика): сходятся с прямым подсчётом, «Мои» — только своё, права и RLS.
-- Используются данные 001–004: сотрудники a1/b1/c1, сделки, задачи, звонки, переписка.

-- ── менеджер b1 ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
declare
  v_from timestamptz := '2026-01-01T00:00:00+05:00';
  v_to timestamptz := now() + interval '1 day';
  r jsonb;
  f jsonb;
  s jsonb;
  e jsonb;
  c jsonb;
  m jsonb;
begin
  -- «Все»
  r := public.rpt_desktop(v_from, v_to, null);
  assert (r -> 'deals' ->> 'open')::int = (select count(*) from public.deals where status = 'open' and archived_at is null), 'открытые сделки';
  assert (r -> 'deals' ->> 'new')::int = (select count(*) from public.deals where archived_at is null and created_at >= v_from and created_at < v_to), 'новые сделки';
  assert (r -> 'tasks' ->> 'open')::int + (r -> 'tasks' ->> 'overdue')::int = (select count(*) from public.tasks where status = 'open'), 'открытые задачи';
  assert (select sum((x ->> 'count')::int) from jsonb_array_elements(r -> 'sources') x) = (r -> 'deals' ->> 'new')::int, 'источники = новые сделки';
  assert (r -> 'calls' ->> 'missed')::int >= 1 and (r -> 'calls' ->> 'incoming')::int >= 1, 'звонки';
  assert (r -> 'chats' ->> 'incoming')::int >= 1, 'входящие сообщения';

  -- «Мои»: только сделки, задачи и звонки b1
  r := public.rpt_desktop(v_from, v_to, '00000000-0000-0000-0000-0000000000b1');
  assert (r -> 'deals' ->> 'open')::int = (select count(*) from public.deals where status = 'open' and archived_at is null
                                           and owner_id = '00000000-0000-0000-0000-0000000000b1'), 'мои открытые сделки';
  assert (r -> 'deals' ->> 'unassigned')::int = 0, 'в «Мои» нет неразобранных';
  assert jsonb_array_length(r -> 'managers') <= 1, 'в «Мои» — только я';

  -- воронка
  f := public.rpt_funnel(v_from, v_to, null);
  assert (select sum((x ->> 'now')::int) from jsonb_array_elements(f -> 'stages') x)
         = (select count(*) from public.deals d join public.pipelines p on p.id = d.pipeline_id and p.is_default
            where d.status = 'open' and d.archived_at is null), 'сейчас в воронке = открытые сделки';
  assert (f -> 'stages' -> 0 ->> 'reached')::int = (f ->> 'cohort')::int, 'первый этап проходят все сделки периода';
  assert (select bool_and((x ->> 'reached') is null) from jsonb_array_elements(f -> 'stages') x where x ->> 'kind' = 'lost'), 'у «Отказа» нет конверсии';

  -- сводный: по дням
  s := public.rpt_series('2026-10-15T00:00:00+05:00', '2026-10-22T00:00:00+05:00', null, 'day');
  assert jsonb_array_length(s) = 7, 'семь дней';
  assert (select sum((x ->> 'new')::int) from jsonb_array_elements(s) x)
         = (select count(*) from public.deals where archived_at is null and created_at >= '2026-10-15T00:00:00+05:00' and created_at < '2026-10-22T00:00:00+05:00'),
         'новые по дням = новые за неделю';
  assert jsonb_array_length(public.rpt_series('2026-01-01T00:00:00+05:00', '2026-12-31T00:00:00+05:00', null, 'month')) = 12, 'двенадцать месяцев';

  -- сотрудники и звонки
  e := public.rpt_employees(v_from, v_to, null);
  assert exists (select 1 from jsonb_array_elements(e) x where x ->> 'id' = '00000000-0000-0000-0000-0000000000b1' and (x ->> 'calls_in')::int >= 1),
    'звонки менеджера в отчёте по сотрудникам';
  e := public.rpt_employees(v_from, v_to, '00000000-0000-0000-0000-0000000000b1');
  assert jsonb_array_length(e) = 1, '«Мои» — одна строка';
  c := public.rpt_calls(v_from, v_to, null);
  assert exists (select 1 from jsonb_array_elements(c) x where x ->> 'id' = '00000000-0000-0000-0000-0000000000b1' and (x ->> 'out')::int >= 2), 'исходящие менеджера';
  assert exists (select 1 from jsonb_array_elements(c) x where x ->> 'id' is null and (x ->> 'missed')::int >= 1), 'пропущенные — без сотрудника';

  -- сделки по менеджерам за период (16.11): новые сходятся с прямым подсчётом; другой период — другие цифры
  m := public.rpt_managers(v_from, v_to, null);
  assert (select coalesce(sum((x ->> 'new')::int), 0) from jsonb_array_elements(m) x)
         = (select count(*) from public.deals where archived_at is null and created_at >= v_from and created_at < v_to), 'новые по менеджерам = новые за период';
  assert (select coalesce(sum((x ->> 'won')::int), 0) from jsonb_array_elements(m) x)
         = (select count(*) from public.deals where archived_at is null and status = 'won' and closed_at >= v_from and closed_at < v_to), 'успешные за период';
  assert jsonb_array_length(public.rpt_managers('2025-01-01T00:00:00+05:00', '2025-02-01T00:00:00+05:00', null)) = 0, 'в периоде без сделок — пусто';

  begin
    perform public.rpt_desktop(v_to, v_from, null);
    raise exception 'перевёрнутый период';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.rpt_series(v_from, v_to, null, 'year; drop table deals');
    raise exception 'неизвестная разбивка';
  exception when sqlstate '22023' then null;
  end;
end $$;
reset role;

-- ── замерщик и руководитель без MFA: RLS — нули ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
declare r jsonb := public.rpt_desktop('2026-01-01T00:00:00+05:00', now() + interval '1 day', null);
begin
  assert (r -> 'deals' ->> 'open')::int = 0 and (r -> 'calls' ->> 'incoming')::int = 0 and jsonb_array_length(r -> 'sources') = 0, 'замерщику — нули';
end $$;
reset role;

set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
declare r jsonb := public.rpt_desktop('2026-01-01T00:00:00+05:00', now() + interval '1 day', null);
begin
  assert (r -> 'deals' ->> 'open')::int = 0, 'руководителю без MFA — нули';
end $$;
reset role;

-- ── отчёты только читают; anon их не вызывает ──
do $$
begin
  assert (select bool_and(p.provolatile = 's' and not p.prosecdef) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname like 'rpt\_%'), 'отчёты — STABLE и SECURITY INVOKER';
  assert not (select bool_or(has_function_privilege('anon', p.oid, 'execute')) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname like 'rpt\_%'), 'anon не вызывает отчёты';
end $$;

select 'reports: ok' as result;
