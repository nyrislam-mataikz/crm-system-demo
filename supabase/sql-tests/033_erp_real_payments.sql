-- ERP «Поступления» (07.12) — настоящие деньги, как в отчёте «Продажи»: оплата, отменённая как ошибочная, не считается
-- ни в своём месяце, ни в месяце отмены; возврат клиенту — минус в день возврата.
-- Случай с боя: 24.11 внесли 740 000, 01.12 отменили как ошибку, 03.12 пришло 560 000 → декабрь показывал «−180 000».
-- Здесь те же суммы в июне–июле 2025 (других оплат в этих месяцах в тестах нет). Менеджер e8 — из 023.

create temp table xr (k text primary key, v text);
grant all on xr to authenticated, service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false);
end $$;

do $$
declare
  v_e8 uuid := '00000000-0000-0000-0000-0000000000e8';
  v_pipe uuid := (select id from public.pipelines where code = 'sales');
  v_new uuid;
  v_contact uuid;
  dx uuid; dy uuid; dz uuid;
  r record;
begin
  select id into v_new from public.pipeline_stages where pipeline_id = v_pipe and code = 'new';
  insert into public.contacts (full_name, phone_e164) values ('Клиент ERP 33', '+77019990033') returning id into v_contact;
  -- X: ошибочная предоплата 24.06 (отменят 01.07)
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount) values (v_contact, v_e8, v_pipe, v_new, 740000) returning id into dx;
  select * into r from public.svc_record_payment(v_e8, dx, 'prepayment', 740000, 'cash', date '2025-06-24', null, gen_random_uuid());
  insert into xr values ('x_pay', r.payment_id::text);
  -- Y: доплата 03.07
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount) values (v_contact, v_e8, v_pipe, v_new, 560000) returning id into dy;
  perform public.svc_record_payment(v_e8, dy, 'balance', 560000, 'kaspi', date '2025-07-03', null, gen_random_uuid());
  -- Z: предоплата 05.07, возврат 10.07 части денег
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount) values (v_contact, v_e8, v_pipe, v_new, 200000) returning id into dz;
  perform public.svc_record_payment(v_e8, dz, 'prepayment', 200000, 'kaspi', date '2025-07-05', null, gen_random_uuid());
  insert into xr values ('x', dx::text), ('z', dz::text);
end $$;

-- отмена от 01.07 и возврат от 10.07 — напрямую (сервис ставит отмене сегодняшнюю дату)
reset role;
insert into public.deal_payments (deal_id, kind, amount, method, paid_on, comment, reverses_payment_id, idempotency_key, created_by)
values ((select v::uuid from xr where k = 'x'), 'reversal', -740000, 'cash', date '2025-07-01', 'Ошибка ввода', (select v::uuid from xr where k = 'x_pay'), gen_random_uuid(), '00000000-0000-0000-0000-0000000000a1');
insert into public.deal_payments (deal_id, kind, amount, method, paid_on, comment, idempotency_key, created_by)
values ((select v::uuid from xr where k = 'z'), 'refund', -50000, 'kaspi', date '2025-07-10', 'Возврат', gen_random_uuid(), '00000000-0000-0000-0000-0000000000a1');

-- ── руководитель с MFA ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$
declare
  v_e8 uuid := '00000000-0000-0000-0000-0000000000e8';
  f jsonb;
begin
  -- 01.07–04.07: только доплата 560 000 (отмена не минусует)
  f := public.rpt_erp_finance(date '2025-07-01', date '2025-07-04');
  assert (f ->> 'payments')::numeric = 560000, format('поступления 01–04.07 = 560 000, а не −180 000 (получено %s)', f ->> 'payments');
  -- июнь: отменённая оплата не считается
  f := public.rpt_erp_finance(date '2025-06-01', date '2025-06-30');
  assert (f ->> 'payments')::numeric = 0, 'июнь: ошибочная оплата не считается';
  assert jsonb_array_length(f -> 'managers') = 0, 'июнь: у менеджера нет поступлений';
  -- июль: 560 000 + 200 000 − 50 000 (возврат — настоящие деньги)
  f := public.rpt_erp_finance(date '2025-07-01', date '2025-07-31');
  assert (f ->> 'payments')::numeric = 710000, 'июль: поступления за вычетом возврата';
  assert (f -> 'months' -> 0 ->> 'payments')::numeric = 710000, 'июль: график';
  assert (select (m ->> 'payments')::numeric from jsonb_array_elements(f -> 'managers') m where (m ->> 'id')::uuid = v_e8) = 710000, 'июль: поступления менеджера';
  -- июнь–июль одним периодом: по месяцам 0 и 710 000
  f := public.rpt_erp_finance(date '2025-06-01', date '2025-07-31');
  assert (f -> 'months' -> 0 ->> 'payments')::numeric = 0 and (f -> 'months' -> 1 ->> 'payments')::numeric = 710000, 'по месяцам';
  -- показатели плана (процент менеджера с поступлений и «лиды с предоплатой»)
  assert public.rpt_erp_metric('payments', null, v_e8, date '2025-06-01', date '2025-06-30') = 0, 'показатель: июнь 0';
  assert public.rpt_erp_metric('payments', null, v_e8, date '2025-07-01', date '2025-07-31') = 710000, 'показатель: июль';
  assert public.rpt_erp_metric('leads_prepaid', null, v_e8, date '2025-06-01', date '2025-06-30') = 0, 'лиды с предоплатой: отменённая предоплата не считается';
  assert public.rpt_erp_metric('leads_prepaid', null, v_e8, date '2025-07-01', date '2025-07-31') = 1, 'лиды с предоплатой: июль — сделка Z';
  -- список настоящих оплат периода
  assert (select count(*) from public.rpt_erp_cash(date '2025-06-01', date '2025-07-31')) = 3, 'настоящие оплаты: доплата, предоплата, возврат';
end $$;

-- ── менеджер e8: свои настоящие оплаты видит, расходы и финансы компании — нет ──
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e8","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.rpt_erp_cash(date '2025-06-01', date '2025-07-31')) = 3, 'менеджер видит свои оплаты';
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.rpt_erp_cash(date '2025-06-01', date '2025-07-31')) = 0, 'чужие оплаты менеджеру не видны';
end $$;

reset role;
select 'erp real payments: ok' as result;
