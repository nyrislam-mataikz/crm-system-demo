-- Расшифровка цифр ERP (07.12): итоги расшифровки совпадают с цифрами финансов и показателями планов — по менеджеру
-- и по всей компании; ошибочные оплаты и отмены — отдельным списком «не считаются»; только руководитель с MFA.
-- Данные: 023 (e8 — менеджер, его успешная сделка в прошлом месяце), 033 (оплаты e8 в июне–июле 2025).

set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$
declare
  v_e8 uuid := '00000000-0000-0000-0000-0000000000e8';
  v_pm date := (date_trunc('month', (now() at time zone 'Asia/Almaty')::date) - interval '1 month')::date;
  v_pe date := (date_trunc('month', (now() at time zone 'Asia/Almaty')::date) - interval '1 day')::date;
  v_cm date := date_trunc('month', (now() at time zone 'Asia/Almaty')::date)::date;
  v_today date := (now() at time zone 'Asia/Almaty')::date;
  b jsonb;
  f jsonb;
  per record;
begin
  -- июль 2025, менеджер e8: деньги и «не считаются»
  b := public.rpt_erp_breakdown(v_e8, date '2025-07-01', date '2025-07-31');
  assert b -> 'employee' ->> 'name' = 'Продажник ERP', 'сотрудник';
  assert (b -> 'cash' ->> 'total')::numeric = 710000, 'поступления: 560 000 + 200 000 − 50 000';
  assert (b -> 'cash' ->> 'count')::int = 3 and jsonb_array_length(b -> 'cash' -> 'rows') = 3, 'поступления: три строки';
  assert (b -> 'cash' ->> 'incoming')::numeric = 760000 and (b -> 'cash' ->> 'refunds')::numeric = 50000, 'оплаты и возвраты';
  assert (select sum((r ->> 'amount')::numeric) from jsonb_array_elements(b -> 'cash' -> 'rows') r) = 710000, 'строки складываются в итог';
  assert (b -> 'cash' -> 'rows' -> 0 ->> 'number') is not null, 'у строки — номер сделки (ссылка в CRM)';
  assert (b -> 'excluded' ->> 'count')::int = 1, 'июль: одна отмена — не считается';
  assert b -> 'excluded' -> 'rows' -> 0 ->> 'kind' = 'reversal' and b -> 'excluded' -> 'rows' -> 0 ->> 'reverses_paid_on' = '2025-06-24', 'отмена оплаты от 24.06';
  assert b -> 'excluded' -> 'rows' -> 0 ->> 'reason' = 'Ошибка ввода', 'причина отмены';
  assert (b -> 'prepaid' ->> 'count')::int = public.rpt_erp_metric('leads_prepaid', null, v_e8, date '2025-07-01', date '2025-07-31'), 'лиды с предоплатой = показатель';
  -- июнь: сама ошибочная оплата — в «не считаются», в деньгах — ничего
  b := public.rpt_erp_breakdown(v_e8, date '2025-06-01', date '2025-06-30');
  assert (b -> 'cash' ->> 'total')::numeric = 0 and (b -> 'cash' ->> 'count')::int = 0, 'июнь: денег нет';
  assert (b -> 'excluded' ->> 'count')::int = 1 and b -> 'excluded' -> 'rows' -> 0 ->> 'reversed_on' = '2025-07-01', 'июнь: ошибочная оплата, отменена 01.07';

  -- совпадение с показателями плана менеджера (прошлый месяц — там его успешная сделка из 023) и текущий месяц
  for per in select * from (values (v_pm, v_pe), (v_cm, v_today), (date '2025-07-01', date '2025-07-31')) t(f, t) loop
    b := public.rpt_erp_breakdown(v_e8, per.f, per.t);
    assert (b -> 'won' ->> 'count')::numeric = public.rpt_erp_metric('deals_won', null, v_e8, per.f, per.t), format('успешные сделки = показатель (%s)', per.f);
    assert (b -> 'won' ->> 'amount')::numeric = public.rpt_erp_metric('revenue_won', null, v_e8, per.f, per.t), format('сумма сделок = показатель (%s)', per.f);
    assert (b -> 'won' ->> 'doors')::numeric = public.rpt_erp_metric('doors_sold', null, v_e8, per.f, per.t), format('двери = показатель (%s)', per.f);
    assert (b -> 'cash' ->> 'total')::numeric = public.rpt_erp_metric('payments', null, v_e8, per.f, per.t), format('поступления = показатель (%s)', per.f);
    assert (b -> 'leads' ->> 'count')::numeric = public.rpt_erp_metric('leads_received', null, v_e8, per.f, per.t), format('лиды = показатель (%s)', per.f);
    assert (b -> 'prepaid' ->> 'count')::numeric = public.rpt_erp_metric('leads_prepaid', null, v_e8, per.f, per.t), format('лиды с предоплатой = показатель (%s)', per.f);
    -- вся компания = финансы
    b := public.rpt_erp_breakdown(null, per.f, per.t);
    f := public.rpt_erp_finance(per.f, per.t);
    assert b -> 'employee' = 'null'::jsonb, 'вся компания — без сотрудника';
    assert (b -> 'won' ->> 'count')::numeric = (f ->> 'deals_won')::numeric, format('компания: сделки = финансы (%s)', per.f);
    assert (b -> 'won' ->> 'amount')::numeric = (f ->> 'revenue_won')::numeric, format('компания: выручка = финансы (%s)', per.f);
    assert (b -> 'won' ->> 'doors')::numeric = (f ->> 'doors_sold')::numeric, format('компания: двери = финансы (%s)', per.f);
    assert (b -> 'cash' ->> 'total')::numeric = (f ->> 'payments')::numeric, format('компания: поступления = финансы (%s)', per.f);
    assert (b -> 'leads' ->> 'count')::numeric = public.rpt_erp_metric('leads_received', null, null, per.f, per.t), format('компания: лиды = общий показатель (%s)', per.f);
    assert (b -> 'prepaid' ->> 'count')::numeric = public.rpt_erp_metric('leads_prepaid', null, null, per.f, per.t), format('компания: лиды с предоплатой (%s)', per.f);
  end loop;
  b := public.rpt_erp_breakdown(v_e8, v_pm, v_pe);
  assert (b -> 'won' ->> 'count')::int >= 1 and (b -> 'won' -> 'rows' -> 0 ->> 'doors')::int >= 1, 'прошлый месяц: успешная сделка с дверями';

  -- неизвестный сотрудник, неверный период
  begin
    perform public.rpt_erp_breakdown('00000000-0000-0000-0000-00000000dead', v_cm, v_today);
    assert false, 'неизвестный сотрудник — ошибка';
  exception when sqlstate 'P0001' then null;
  end;
  begin
    perform public.rpt_erp_breakdown(null, v_today, v_cm - 1);
    assert false, 'перевёрнутый период — ошибка';
  exception when sqlstate '22023' then null;
  end;
end $$;

-- менеджер и руководитель без MFA — нет доступа
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e8","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin
  begin
    perform public.rpt_erp_breakdown('00000000-0000-0000-0000-0000000000e8', date '2025-07-01', date '2025-07-31');
    assert false, 'менеджеру расшифровка недоступна';
  exception when insufficient_privilege then null;
  end;
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin
  begin
    perform public.rpt_erp_breakdown(null, date '2025-07-01', date '2025-07-31');
    assert false, 'руководителю без MFA — нет';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
select 'erp breakdown: ok' as result;
