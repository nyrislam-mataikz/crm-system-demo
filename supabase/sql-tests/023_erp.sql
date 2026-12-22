-- ERP: планы и ступени, оклад и процент, авансы (только добавление, удержание только из оклада), закрытие месяца
-- (снимок, порядок месяцев, аннулирование), расходы (аннулирование вместо удаления), цех (ресурс деталей),
-- права: менеджер видит только своё, цех — станки, замерщик — ничего.
-- Данные 001–022: a1 (руководитель), c1 (замерщик); здесь свой менеджер e8 (без чужих сделок и оплат).

-- сотрудник цеха и «чистый» менеджер продаж без сделок из прошлых тестов (как postgres: auth.users сервису не выдана)
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e7', 'erp-workshop@test.kz'),
  ('00000000-0000-0000-0000-0000000000e8', 'erp-sales@test.kz');
insert into public.profiles (id, full_name, email, role, active, team) values
  ('00000000-0000-0000-0000-0000000000e7', 'Цеховой', 'erp-workshop@test.kz', 'manager', true, 'workshop'),
  ('00000000-0000-0000-0000-0000000000e8', 'Продажник ERP', 'erp-sales@test.kz', 'manager', true, 'sales');

create temp table xe (k text primary key, v text);
grant all on xe to authenticated, service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false);
end $$;

do $$
declare
  v_month date := (date_trunc('month', app.biz_today()) - interval '1 month')::date; -- закончившийся месяц: только его можно закрыть
  v_cur date := date_trunc('month', app.biz_today())::date;
  v_b1 uuid := '00000000-0000-0000-0000-0000000000e8';
  v_a1 uuid := '00000000-0000-0000-0000-0000000000a1';
  v_contact uuid;
  v_pipe uuid := (select id from public.pipelines where code = 'sales');
  v_new uuid;
  v_won uuid;
  v_deal uuid;
  v_plan uuid;
  v_adv uuid;
  v_slip uuid;
  c jsonb;
  pr jsonb;
begin
  select id into v_new from public.pipeline_stages where pipeline_id = v_pipe and code = 'new';
  select id into v_won from public.pipeline_stages where pipeline_id = v_pipe and code = 'won';
  insert into public.contacts (full_name, phone_e164) values ('Клиент ERP', '+77019990001') returning id into v_contact;
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount, doors_count) values (v_contact, v_b1, v_pipe, v_new, 1000000, 4) returning id into v_deal;
  insert into xe values ('deal', v_deal::text);
  -- оплата 700 000 в этом месяце
  insert into public.deal_payments (deal_id, kind, amount, method, paid_on, idempotency_key, created_by)
  values (v_deal, 'prepayment', 700000, 'cash', v_month + 10, gen_random_uuid(), v_b1);
  -- пожелания: 3 шпон + 1 ПВХ (замера нет → двери считаются по пожеланиям)
  insert into public.deal_door_wishes (deal_id, qty, spec, created_by) values
    (v_deal, 3, '{"coatings":["veneer"]}', v_b1), (v_deal, 1, '{"coatings":["pvc"]}', v_b1);
  update public.deals set stage_id = v_won where id = v_deal;
  assert (select status from public.deals where id = v_deal) = 'won', 'сделка успешна';
  -- сделка закрыта в прошлом месяце (closed_at закрытой сделки триггер не трогает)
  update public.deals set closed_at = (v_month + 10)::timestamp at time zone 'Asia/Almaty' where id = v_deal;

  -- двери сделки: 4 всего, 3 шпон, 1 ПВХ
  assert (select total from public.rpt_erp_deal_doors(v_deal, 4)) = 4, 'двери: всего 4';
  assert (select (by_kind ->> 'veneer')::int from public.rpt_erp_deal_doors(v_deal, 4)) = 3, 'двери: 3 шпон';
  assert public.rpt_erp_metric('doors_sold', 'veneer', v_b1, v_month, (v_month + interval '1 month' - interval '1 day')::date) = 3, 'показатель: двери шпон';
  assert public.rpt_erp_metric('revenue_won', 'pvc', v_b1, v_month, (v_month + interval '1 month' - interval '1 day')::date) = 250000, 'показатель: доля суммы по ПВХ';
  assert public.rpt_erp_metric('payments', null, v_b1, v_month, (v_month + interval '1 month' - interval '1 day')::date) = 700000, 'показатель: поступления';
  assert public.rpt_erp_metric('deals_won', null, v_b1, v_month, (v_month + interval '1 month' - interval '1 day')::date) = 1, 'показатель: сделки';

  -- ── Ступени: проверки jsonb ──
  begin
    insert into public.erp_plans (scope, employee_id, period_month, metric, target, tiers, created_by)
    values ('employee', v_b1, v_month, 'deals_won', 2, '[{"threshold_percent":100,"reward_kind":"fixed","reward_value":1},{"threshold_percent":100,"reward_kind":"fixed","reward_value":2}]', v_a1);
    raise exception 'повтор порога';
  exception when check_violation then null;
  end;
  begin
    insert into public.erp_plans (scope, employee_id, period_month, metric, target, tiers, created_by)
    values ('employee', v_b1, v_month, 'deals_won', 2, '[{"threshold_percent":100,"reward_kind":"percent","reward_value":150}]', v_a1);
    raise exception 'процент > 100';
  exception when check_violation then null;
  end;
  begin
    insert into public.erp_plans (scope, employee_id, period_month, metric, target, created_by) values ('employee', v_b1, v_month + 5, 'deals_won', 2, v_a1);
    raise exception 'месяц не с первого числа';
  exception when check_violation then null;
  end;
  begin
    insert into public.erp_plans (scope, employee_id, period_month, metric, door_kind, target, created_by) values ('employee', v_b1, v_month, 'payments', 'veneer', 2, v_a1);
    raise exception 'вид дверей у поступлений';
  exception when check_violation then null;
  end;
  begin
    insert into public.erp_plans (scope, period_month, metric, door_kind, target, created_by) values ('workshop', v_month, 'doors_produced', 'veneer', 20, v_a1);
    raise exception 'вид дверей у плана цеха';
  exception when check_violation then null;
  end;
  -- ступень без ключа или с неизвестным видом награды не принимается (NULL в проверке — не «прошла»)
  begin
    insert into public.erp_plans (scope, employee_id, period_month, metric, target, tiers, created_by) values ('employee', v_b1, v_month, 'deals_won', 2, '[{"threshold_percent":100,"reward_value":500}]', v_a1);
    raise exception 'ступень без вида награды';
  exception when check_violation then null;
  end;
  begin
    insert into public.erp_plans (scope, employee_id, period_month, metric, target, tiers, created_by) values ('employee', v_b1, v_month, 'deals_won', 2, '[{}]', v_a1);
    raise exception 'пустая ступень';
  exception when check_violation then null;
  end;
  begin
    insert into public.erp_plans (scope, employee_id, period_month, metric, target, created_by) values ('workshop', null, v_month, 'deals_won', 2, v_a1);
    raise exception 'план цеха не по дверям';
  exception when check_violation then null;
  end;

  -- план: 2 сделки; ступени 50 % → 10 000, 100 % → 5 % от суммы сделок
  insert into public.erp_plans (scope, employee_id, period_month, metric, target, tiers, created_by)
  values ('employee', v_b1, v_month, 'deals_won', 2, '[{"threshold_percent":50,"reward_kind":"fixed","reward_value":10000},{"threshold_percent":100,"reward_kind":"percent","reward_value":5}]', v_a1)
  returning id into v_plan;
  insert into xe values ('plan', v_plan::text);
  begin
    insert into public.erp_plans (scope, employee_id, period_month, metric, target, created_by) values ('employee', v_b1, v_month, 'deals_won', 3, v_a1);
    raise exception 'второй такой же план';
  exception when unique_violation then null;
  end;
  pr := public.rpt_erp_plan_progress(v_b1, v_month);
  assert jsonb_array_length(pr) = 1, 'один план';
  assert (pr -> 0 ->> 'percent')::numeric = 50, 'выполнение 50 %';
  assert (pr -> 0 -> 'reached' ->> 'bonus')::numeric = 10000, 'бонус первой ступени';
  assert (pr -> 0 -> 'tiers' -> 1 ->> 'bonus')::numeric = 50000, 'вторая ступень: 5 % от 1 000 000';
  assert (pr -> 0 -> 'tiers' -> 1 ->> 'reached')::boolean = false, 'вторая не достигнута';

  -- ── Без оклада месяц не закрывается, а расчёт говорит об этом ──
  assert (public.rpt_erp_payslip_calc(v_b1, v_month) ->> 'has_compensation')::boolean = false, 'оклада нет';
  begin
    perform public.svc_erp_close_payslip(v_a1, v_b1, v_month);
    raise exception 'закрыт без оклада';
  exception when raise_exception then
    if sqlerrm <> 'guard:no_compensation' then raise; end if;
  end;
  -- ── Оклад и процент ──
  insert into public.erp_compensation (employee_id, effective_from, base_salary, commission_percent, commission_basis, created_by)
  values (v_b1, date '2020-01-01', 200000, 2, 'payments', v_a1);
  -- ── Авансы: 50 000 и 300 000 (больше оклада) ──
  insert into public.erp_advances (employee_id, paid_on, amount, created_by) values (v_b1, v_month + 5, 50000, v_a1) returning id into v_adv;
  insert into xe values ('adv', v_adv::text);
  insert into public.erp_advances (employee_id, paid_on, amount, created_by) values (v_b1, v_month + 6, 300000, v_a1);
  begin
    insert into public.erp_advances (employee_id, paid_on, amount, created_by) values (v_b1, app.biz_today() + 1, 1, v_a1);
    raise exception 'аванс из будущего';
  exception when raise_exception then
    if sqlerrm <> 'guard:payment_in_future' then raise; end if;
  end;
  -- правка аванса: у сервера нет UPDATE на реестр; а если бы был — остановил бы триггер «только добавление»
  begin
    update public.erp_advances set amount = 1 where id = v_adv;
    raise exception 'аванс правится';
  exception when insufficient_privilege then null;
    when raise_exception then
      if sqlerrm <> 'append_only' then raise; end if;
  end;
  -- сторно 50 000
  insert into public.erp_advances (employee_id, paid_on, amount, comment, reverses_advance_id, created_by) values (v_b1, v_month + 5, -50000, 'ошибка', v_adv, v_a1);
  begin
    insert into public.erp_advances (employee_id, paid_on, amount, comment, reverses_advance_id, created_by) values (v_b1, v_month + 5, -50000, 'x', v_adv, v_a1);
    raise exception 'второе сторно';
  exception when unique_violation then null;
  end;
  begin
    insert into public.erp_advances (employee_id, paid_on, amount, comment, reverses_advance_id, created_by) values (v_b1, v_month + 5, -1, 'x', v_adv, v_a1);
    raise exception 'сторно не на всю сумму';
  exception when raise_exception then
    if sqlerrm <> 'guard:invalid_reversal' then raise; end if;
  end;

  -- расчёт: оклад 200 000, процент 2 % от 700 000 = 14 000, бонус 10 000, долг 300 000 → удержано 200 000, остаток 100 000
  c := public.rpt_erp_payslip_calc(v_b1, v_month);
  assert (c ->> 'has_compensation')::boolean, 'оклад есть';
  assert (c ->> 'gross')::numeric = 224000, 'начислено 224 000';
  assert (c ->> 'commission')::numeric = 14000, 'процент 14 000';
  assert (c ->> 'kpi_bonus')::numeric = 10000, 'бонус 10 000';
  assert (c ->> 'advances_outstanding')::numeric = 300000, 'долг 300 000';
  assert (c ->> 'advance_deducted')::numeric = 200000, 'удержано только оклад';
  assert (c ->> 'advance_carry')::numeric = 100000, 'остаток 100 000';
  assert (c ->> 'total')::numeric = 24000, 'к выплате 24 000';

  -- ── Закрытие месяца ──
  -- текущий (незаконченный) месяц закрыть нельзя
  begin
    perform public.svc_erp_close_payslip(v_a1, v_b1, v_cur);
    raise exception 'закрыт текущий месяц';
  exception when raise_exception then
    if sqlerrm <> 'guard:payroll_future' then raise; end if;
  end;
  v_slip := public.svc_erp_close_payslip(v_a1, v_b1, v_month);
  insert into xe values ('slip', v_slip::text);
  assert (select total from public.erp_payslips where id = v_slip) = 24000, 'снимок к выплате';
  begin
    perform public.svc_erp_close_payslip(v_a1, v_b1, v_month);
    raise exception 'двойное закрытие';
  exception when raise_exception then
    if sqlerrm <> 'guard:payroll_closed' then raise; end if;
  end;
  -- закрытый месяц: план не меняется, аванс этого месяца не сторнируется
  begin
    update public.erp_plans set target = 5 where id = v_plan;
    raise exception 'план закрытого месяца изменён';
  exception when raise_exception then
    if sqlerrm <> 'guard:payroll_closed' then raise; end if;
  end;
  begin
    insert into public.erp_advances (employee_id, paid_on, amount, comment, reverses_advance_id, created_by)
    select v_b1, v_month + 6, -300000, 'x', id, v_a1 from public.erp_advances where employee_id = v_b1 and amount = 300000;
    raise exception 'сторно удержанного аванса';
  exception when raise_exception then
    if sqlerrm <> 'guard:advance_deducted' then raise; end if;
  end;
  -- следующий месяц: остаток долга 100 000 удерживается из оклада
  c := public.rpt_erp_payslip_calc(v_b1, (v_month + interval '1 month')::date);
  assert (c ->> 'advances_outstanding')::numeric = 100000, 'остаток перешёл';
  assert (c ->> 'advance_deducted')::numeric = 100000, 'остаток удержан';
  -- предыдущий месяц закрыть нельзя после более позднего (порядок)
  begin
    perform public.svc_erp_close_payslip(v_a1, v_b1, (v_month - interval '1 month')::date);
    raise exception 'закрыт месяц до уже закрытого';
  exception when raise_exception then
    if sqlerrm <> 'guard:payroll_later_closed' then raise; end if;
  end;
  -- лист не правится, только аннулируется
  begin
    update public.erp_payslips set total = 1 where id = v_slip;
    raise exception 'лист правится';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;
  begin
    delete from public.erp_payslips where id = v_slip;
    raise exception 'лист удалён';
  exception when insufficient_privilege or raise_exception then
    if sqlerrm = 'лист удалён' then raise; end if;
  end;
  update public.erp_payslips set voided_at = now(), voided_by = v_a1, void_reason = 'пересчёт' where id = v_slip;
  update public.erp_plans set target = 5 where id = v_plan;
  assert (select version from public.erp_plans where id = v_plan) = 2, 'план снова правится';
  assert exists (select 1 from public.audit_log where table_name = 'erp_payslips' and record_id = v_slip::text), 'лист в журнале';

  -- ── Расходы ──
  insert into public.erp_expenses (category_id, spent_on, amount, created_by)
  values ((select id from public.erp_expense_categories where code = 'rent_office'), v_month + 3, 350000, v_a1);
  begin
    insert into public.erp_expenses (category_id, spent_on, amount, created_by) values ((select id from public.erp_expense_categories where code = 'rent_office'), app.biz_today(), 0, v_a1);
    raise exception 'расход 0';
  exception when check_violation then null;
  end;
  begin
    delete from public.erp_expenses;
    raise exception 'расход удалён';
  exception when insufficient_privilege or raise_exception then
    if sqlerrm = 'расход удалён' then raise; end if;
  end;
  -- ── Цех: деталь с ресурсом 15 дверей; сделка попала на этап «изготовлено» ──
  insert into public.erp_machines (name, created_by) values ('Станок № 1', v_a1);
  insert into public.erp_machine_parts (machine_id, name, resource_kind, resource_total, installed_on, created_by)
  values ((select id from public.erp_machines where name = 'Станок № 1'), 'Пильный диск', 'doors', 15, app.biz_today() - 10, v_a1);
  update public.settings set erp_workshop_done_stage = 'won' where id;
  -- история этапа — сегодня (текущий месяц): изготовлено считается по первому попаданию на этап
  assert public.rpt_erp_doors_produced(v_cur, (v_cur + interval '1 month' - interval '1 day')::date) >= 4, 'изготовлено ≥ 4';
  assert (public.rpt_erp_workshop(v_cur) -> 'machines' -> 0 -> 'parts' -> 0 ->> 'used')::int >= 4, 'износ детали считается';
  perform public.svc_erp_part_service(v_a1, (select id from public.erp_machine_parts where name = 'Пильный диск'), 1, 'replaced', app.biz_today(), 'новый диск', 20);
  assert (select resource_total from public.erp_machine_parts where name = 'Пильный диск') = 20, 'новый ресурс';
  assert (select count(*) from public.erp_machine_events where kind = 'replaced') = 1, 'событие замены';
  begin
    perform public.svc_erp_part_service(v_a1, (select id from public.erp_machine_parts where name = 'Пильный диск'), 1, 'serviced', app.biz_today(), null, null);
    raise exception 'старая версия принята';
  exception when raise_exception then
    if sqlerrm <> 'version_conflict' then raise; end if;
  end;
end $$;
reset role;

-- ── Менеджер: видит только свои планы, оклад и авансы; чужие — нет; писать не может ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e8","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.erp_plans) = 1, 'менеджер видит свой план';
  assert (select count(*) from public.erp_compensation) = 1, 'менеджер видит свой оклад';
  assert (select count(*) from public.erp_advances) = 3, 'менеджер видит свои авансы';
  assert (select count(*) from public.erp_expenses) = 0, 'расходы менеджеру не видны';
  assert (select count(*) from public.erp_machines) = 0, 'станки менеджеру продаж не видны';
  assert (public.rpt_erp_my_plan((date_trunc('month', (now() at time zone 'Asia/Almaty')::date) - interval '1 month')::date) ->> 'total')::numeric = 14000, 'мой план: расчёт (цель 5 → 20 %, бонуса нет)';
  assert (public.rpt_erp_my_plan((date_trunc('month', (now() at time zone 'Asia/Almaty')::date) - interval '1 month')::date) -> 'payslip') = 'null'::jsonb, 'мой план: лист аннулирован — нет';
  -- отчёты руководителя сотруднику недоступны и внутри базы
  begin
    perform public.rpt_erp_payroll(date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date);
    raise exception 'зарплата всех видна менеджеру';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.rpt_erp_finance(date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date, (now() at time zone 'Asia/Almaty')::date);
    raise exception 'финансы видны менеджеру';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.erp_advances (employee_id, paid_on, amount, created_by) values (auth.uid(), (now() at time zone 'Asia/Almaty')::date, 1, auth.uid());
    raise exception 'менеджер выписал аванс';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.erp_plans set target = 1;
    raise exception 'менеджер правит план';
  exception when insufficient_privilege then null;
  end;
end $$;
-- ── Цех: станки видит, зарплату и чужие планы — нет ──
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e7","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.erp_machines) = 1, 'цех видит станки';
  assert (select count(*) from public.erp_compensation) = 0, 'цех не видит чужие оклады';
  assert (select count(*) from public.erp_plans where scope = 'employee') = 0, 'цех не видит планы менеджеров';
  assert (public.rpt_erp_workshop(date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date) ->> 'produced')::int >= 4, 'цех: отчёт';
end $$;
-- ── Замерщик и руководитель без MFA: ничего ──
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.erp_plans) + (select count(*) from public.erp_machines) + (select count(*) from public.erp_advances) = 0, 'замерщику ничего';
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.erp_expenses) = 0, 'руководителю без MFA — ничего';
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$
begin
  assert (select count(*) from public.erp_expenses) = 1, 'руководитель с MFA видит расходы';
  assert jsonb_array_length(public.rpt_erp_kpi(date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date)) >= 1, 'KPI команды';
  declare
    v_pm date := (date_trunc('month', (now() at time zone 'Asia/Almaty')::date) - interval '1 month')::date;
    f jsonb;
  begin
    f := public.rpt_erp_finance(v_pm, (v_pm + interval '1 month' - interval '1 day')::date);
    assert (f -> 'expenses' -> 0 ->> 'sum')::numeric = 350000, 'финансы: аренда офиса';
    assert (f ->> 'payments')::numeric >= 700000, 'финансы: поступления';
    -- лист аннулирован → зарплата за прошлый месяц считается живым расчётом: начислено 214 000
    -- (оклад 200 000 + процент 14 000; бонуса нет — цель плана стала 5), а не 14 000 «к выплате» после удержания аванса
    assert (f -> 'payroll' ->> 'estimated')::numeric = 214000, 'финансы: зарплата как начислено';
    -- за первые 10 дней месяца — доля месяца
    f := public.rpt_erp_finance(v_pm, v_pm + 9);
    assert (f -> 'payroll' ->> 'estimated')::numeric < 214000 and (f -> 'payroll' ->> 'estimated')::numeric > 0, 'финансы: доля месяца';
  end;
  begin
    perform public.svc_erp_close_payslip('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000e8', date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date);
    raise exception 'svc доступна клиенту';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'erp: ok' as result;
