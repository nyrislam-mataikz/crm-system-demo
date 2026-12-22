-- Отчёт «Продажи» (30.11): продажа — по первой внесённой оплате, а не по переносу в «Успешно».
-- Отменённая оплата (сторно) не считается нигде; сделка с полным возвратом — не продажа; доплата по прошлой продаже —
-- деньги периода, но не новая продажа. Менеджер видит только свои продажи (RLS), руководитель — все.
-- Данные: a1 (руководитель), b1 (менеджер из 001), e8 (менеджер продаж из 024). Период — март 2026 (других оплат в нём нет).

create temp table xs (k text primary key, v text);
grant all on xs to authenticated, service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false);
end $$;

do $$
declare
  v_e8 uuid := '00000000-0000-0000-0000-0000000000e8';
  v_b1 uuid := '00000000-0000-0000-0000-0000000000b1';
  v_a1 uuid := '00000000-0000-0000-0000-0000000000a1';
  v_pipe uuid := (select id from public.pipelines where code = 'sales');
  v_new uuid;
  v_won uuid;
  v_contact uuid;
  d1 uuid; d2 uuid; d3 uuid; d4 uuid; d5 uuid; d6 uuid;
  r record;
begin
  select id into v_new from public.pipeline_stages where pipeline_id = v_pipe and code = 'new';
  select id into v_won from public.pipeline_stages where pipeline_id = v_pipe and code = 'won';
  insert into public.contacts (full_name, phone_e164) values ('Клиент продаж 32', '+77019990032') returning id into v_contact;

  -- 1) настоящая продажа: предоплата 05.03, доплата 20.03 — одна продажа, деньги — обе оплаты
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount) values (v_contact, v_e8, v_pipe, v_new, 500000) returning id into d1;
  perform public.svc_record_payment(v_e8, d1, 'prepayment', 300000, 'kaspi', date '2026-03-05', null, gen_random_uuid());
  perform public.svc_record_payment(v_e8, d1, 'balance', 200000, 'cash', date '2026-03-20', null, gen_random_uuid());

  -- 2) ошибочная оплата, отменена (сторно) — не продажа и не деньги
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount) values (v_contact, v_e8, v_pipe, v_new, 400000) returning id into d2;
  select * into r from public.svc_record_payment(v_e8, d2, 'prepayment', 100000, 'kaspi', date '2026-03-10', null, gen_random_uuid());
  perform public.svc_reverse_payment(v_a1, r.payment_id, 'Ошибка ввода', gen_random_uuid());

  -- 3) оплатил и получил всё обратно — не продажа; деньги периода: +150 000 − 150 000
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount) values (v_contact, v_e8, v_pipe, v_new, 150000) returning id into d3;
  perform public.svc_record_payment(v_e8, d3, 'prepayment', 150000, 'kaspi', date '2026-03-12', null, gen_random_uuid());

  -- 4) «Успешно» без оплаты — не продажа
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount) values (v_contact, v_e8, v_pipe, v_won, 900000) returning id into d4;

  -- 5) продажа в феврале, доплата в марте — в марте не новая продажа, но деньги марта
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, amount) values (v_contact, v_e8, v_pipe, v_new, 150000) returning id into d5;
  perform public.svc_record_payment(v_e8, d5, 'prepayment', 100000, 'kaspi', date '2026-02-20', null, gen_random_uuid());
  perform public.svc_record_payment(v_e8, d5, 'balance', 50000, 'kaspi', date '2026-03-15', null, gen_random_uuid());

  -- 6) продажа другого менеджера, сумма сделки не указана
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id) values (v_contact, v_b1, v_pipe, v_new) returning id into d6;
  perform public.svc_record_payment(v_b1, d6, 'prepayment', 70000, 'cash', date '2026-03-07', null, gen_random_uuid());

  insert into xs values ('d1', (select number::text from public.deals where id = d1)), ('d2', (select number::text from public.deals where id = d2)),
    ('d3', (select number::text from public.deals where id = d3)), ('d4', (select number::text from public.deals where id = d4)),
    ('d5', (select number::text from public.deals where id = d5)), ('d6', (select number::text from public.deals where id = d6)),
    ('d3id', d3::text);
end $$;

-- возврат по сделке 3 (в CRM возвраты пока вносятся только переносом из amoCRM — пишем напрямую)
reset role;
insert into public.deal_payments (deal_id, kind, amount, method, paid_on, comment, idempotency_key, created_by)
values ((select v::uuid from xs where k = 'd3id'), 'refund', -150000, 'kaspi', date '2026-03-25', 'Возврат', gen_random_uuid(), '00000000-0000-0000-0000-0000000000a1');

-- ── руководитель с MFA: все продажи ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$
declare
  v_from timestamptz := '2026-03-01 00:00+05';
  v_to timestamptz := '2026-04-01 00:00+05';
  e8 jsonb := public.rpt_sales(v_from, v_to, '00000000-0000-0000-0000-0000000000e8');
  t jsonb := e8 -> 'totals';
  nums int[] := array(select (x ->> 'number')::int from jsonb_array_elements(public.rpt_sales(v_from, v_to, null) -> 'list') x);
begin
  assert (t ->> 'sales')::int = 1, 'у e8 одна продажа (сторно, возврат, «Успешно» без оплаты и февральская — не продажи)';
  assert (t ->> 'sales_sum')::numeric = 500000, 'сумма продаж — сумма сделки';
  assert (e8 -> 'list' -> 0 ->> 'paid_on') = '2026-03-05', 'дата продажи — первая оплата';
  assert (e8 -> 'list' -> 0 ->> 'paid')::numeric = 500000, 'оплачено по продаже — обе оплаты';
  assert (t ->> 'incoming')::numeric = 700000, 'поступления: 300 000 + 200 000 + 150 000 + 50 000 (сторно не считается)';
  assert (t ->> 'refunds')::numeric = 150000, 'возвраты';
  assert (t ->> 'received')::numeric = 550000, 'поступило за вычетом возвратов';
  assert (select v::int from xs where k = 'd1') = any (nums) and (select v::int from xs where k = 'd6') = any (nums), 'руководитель видит продажи всех';
  assert not ((select v::int from xs where k = 'd2') = any (nums) or (select v::int from xs where k = 'd3') = any (nums)
    or (select v::int from xs where k = 'd4') = any (nums) or (select v::int from xs where k = 'd5') = any (nums)), 'не продажи в список не попали';
  assert (public.rpt_sales(v_from, v_to, '00000000-0000-0000-0000-0000000000b1') -> 'totals' ->> 'no_amount')::int >= 1, 'продажа без суммы сделки отмечена';
end $$;

-- ── менеджер e8: только свои ──
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e8","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
declare
  nums int[] := array(select (x ->> 'number')::int from jsonb_array_elements(public.rpt_sales('2026-03-01 00:00+05', '2026-04-01 00:00+05', null) -> 'list') x);
begin
  assert (select v::int from xs where k = 'd1') = any (nums), 'свою продажу видит';
  assert not ((select v::int from xs where k = 'd6') = any (nums)), 'чужую продажу не видит';
end $$;

-- ── неверный период ──
do $$ begin
  begin
    perform public.rpt_sales('2026-04-01 00:00+05', '2026-03-01 00:00+05', null);
    assert false, 'перевёрнутый период — ошибка';
  exception when sqlstate '22023' then null;
  end;
end $$;

reset role;
select 'sales report: ok' as result;
