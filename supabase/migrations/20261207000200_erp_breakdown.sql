-- 07.12: расшифровка цифр ERP (решение руководства: «провалиться» в менеджера или в цифру на главной и видеть, из каких
-- сделок она сложилась, со ссылкой на сделку в CRM).
-- Те же правила отбора, что в rpt_erp_finance / rpt_erp_metric (итоги здесь совпадают с ними — сверяет тест 034):
--  • успешные сделки — закрыты «Успешно» в периоде, не в архиве; сумма — сумма сделки; двери — rpt_erp_deal_doors;
--  • поступления — настоящие оплаты (rpt_erp_cash): без ошибочных оплат и их отмен, возвраты — минусом;
--  • «не считаются» — ошибочные оплаты и отмены за период, отдельно, чтобы было видно, почему их нет в сумме;
--  • полученные лиды — журнал lead_assignments без повторных клиентов;
--  • лиды с предоплатой — первая настоящая предоплата сделки в периоде, клиенту не вернули всё.
-- p_employee null — вся компания. Только руководитель с MFA (как финансы). Строк в каждом списке — не больше 1000,
-- итоги — по всем.

create or replace function public.rpt_erp_breakdown(p_employee uuid, p_from date, p_to date)
returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_from timestamptz := p_from::timestamp at time zone 'Asia/Almaty';
  v_to timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Almaty';
  v_limit constant int := 1000;
  v_employee jsonb;
  v_won jsonb;
  v_cash jsonb;
  v_excluded jsonb;
  v_leads jsonb;
  v_prepaid jsonb;
begin
  if (select app.effective_role()) is distinct from 'admin' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  if p_employee is not null then
    select jsonb_build_object('id', p.id, 'name', p.full_name, 'role', p.role, 'team', p.team, 'active', p.active) into v_employee
    from public.profiles p where p.id = p_employee;
    if v_employee is null then
      raise exception 'not_found' using errcode = 'P0001';
    end if;
  end if;

  -- успешные сделки
  with w as (
    select d.id, d.number, d.title, d.amount, d.closed_at, d.owner_id, d.contact_id, dd.total as doors, dd.by_kind
    from public.deals d
    cross join lateral public.rpt_erp_deal_doors(d.id, d.doors_count) dd
    where (p_employee is null or d.owner_id = p_employee) and d.status = 'won' and d.archived_at is null
      and d.closed_at >= v_from and d.closed_at < v_to
  ),
  top as (select * from w order by w.closed_at desc, w.number desc limit v_limit)
  select jsonb_build_object(
    'count', (select count(*) from w),
    'amount', (select coalesce(sum(w.amount), 0) from w),
    'doors', (select coalesce(sum(w.doors), 0) from w),
    'no_amount', (select count(*) from w where w.amount is null),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
          'number', t.number, 'title', t.title, 'client', c.full_name, 'owner', pr.full_name,
          'date', to_char(t.closed_at at time zone 'Asia/Almaty', 'YYYY-MM-DD'),
          'amount', t.amount, 'doors', t.doors, 'by_kind', t.by_kind)
        order by t.closed_at desc, t.number desc)
      from top t
      left join public.contacts c on c.id = t.contact_id
      left join public.profiles pr on pr.id = t.owner_id), '[]'::jsonb)
  ) into v_won;

  -- поступления (настоящие оплаты)
  with k as (
    select c.id, c.kind, c.amount, c.paid_on, c.method, d.number, d.contact_id, d.owner_id
    from public.rpt_erp_cash(p_from, p_to) c
    join public.deals d on d.id = c.deal_id
    where p_employee is null or d.owner_id = p_employee
  ),
  top as (select * from k order by k.paid_on desc, k.number desc, k.id limit v_limit)
  select jsonb_build_object(
    'count', (select count(*) from k),
    'total', (select coalesce(sum(k.amount), 0) from k),
    'incoming', (select coalesce(sum(k.amount) filter (where k.amount > 0), 0) from k),
    'refunds', (select coalesce(-sum(k.amount) filter (where k.amount < 0), 0) from k),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', t.id, 'number', t.number, 'client', c.full_name, 'owner', pr.full_name,
          'date', t.paid_on, 'kind', t.kind, 'method', t.method, 'amount', t.amount)
        order by t.paid_on desc, t.number desc, t.id)
      from top t
      left join public.contacts c on c.id = t.contact_id
      left join public.profiles pr on pr.id = t.owner_id), '[]'::jsonb)
  ) into v_cash;

  -- не считаются: ошибочные оплаты (отменены) и сами отмены, внесённые в периоде
  with x as (
    select pm.id, pm.kind, pm.amount, pm.paid_on, pm.comment, d.number, d.contact_id, d.owner_id,
           o.paid_on as reverses_paid_on, rv.paid_on as reversed_on, rv.comment as reversed_reason
    from public.deal_payments pm
    join public.deals d on d.id = pm.deal_id
    left join public.deal_payments o on o.id = pm.reverses_payment_id
    left join public.deal_payments rv on rv.reverses_payment_id = pm.id
    where pm.paid_on between p_from and p_to
      and (p_employee is null or d.owner_id = p_employee)
      and (pm.kind = 'reversal' or rv.id is not null)
  ),
  top as (select * from x order by x.paid_on desc, x.number desc, x.id limit v_limit)
  select jsonb_build_object(
    'count', (select count(*) from x),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', t.id, 'number', t.number, 'client', c.full_name, 'owner', pr.full_name,
          'date', t.paid_on, 'kind', t.kind, 'amount', t.amount,
          'reverses_paid_on', t.reverses_paid_on, 'reversed_on', t.reversed_on,
          'reason', coalesce(case when t.kind = 'reversal' then t.comment end, t.reversed_reason))
        order by t.paid_on desc, t.number desc, t.id)
      from top t
      left join public.contacts c on c.id = t.contact_id
      left join public.profiles pr on pr.id = t.owner_id), '[]'::jsonb)
  ) into v_excluded;

  -- полученные лиды (итог — как rpt_erp_metric: по журналу, без соединения со сделками)
  with l as (
    select a.id, a.deal_id, a.profile_id, a.via, a.assigned_at
    from public.lead_assignments a
    where (p_employee is null or a.profile_id = p_employee) and a.via <> 'returning'
      and a.assigned_at >= v_from and a.assigned_at < v_to
  ),
  top as (select * from l order by l.assigned_at desc, l.id limit v_limit)
  select jsonb_build_object(
    'count', (select count(*) from l),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
          'number', d.number, 'client', c.full_name, 'owner', pr.full_name,
          'date', to_char(t.assigned_at at time zone 'Asia/Almaty', 'YYYY-MM-DD'),
          'time', to_char(t.assigned_at at time zone 'Asia/Almaty', 'HH24:MI'), 'via', t.via)
        order by t.assigned_at desc, t.id)
      from top t
      left join public.deals d on d.id = t.deal_id
      left join public.contacts c on c.id = d.contact_id
      left join public.profiles pr on pr.id = t.profile_id), '[]'::jsonb)
  ) into v_leads;

  -- лиды с предоплатой (сначала сделки с предоплатой в периоде — так быстрее, результат тот же)
  with p as (
    select d.id, d.number, d.contact_id, d.owner_id, f.first_prepaid, f.net
    from public.deals d
    join lateral (
      select min(pm.paid_on) filter (where pm.kind = 'prepayment') as first_prepaid, sum(pm.amount) as net
      from public.deal_payments pm
      where pm.deal_id = d.id and pm.kind <> 'reversal'
        and not exists (select 1 from public.deal_payments r where r.reverses_payment_id = pm.id)
    ) f on true
    where d.id in (select pm.deal_id from public.deal_payments pm where pm.kind = 'prepayment' and pm.paid_on between p_from and p_to)
      and (p_employee is null or d.owner_id = p_employee) and d.archived_at is null
      and f.first_prepaid >= p_from and f.first_prepaid <= p_to and f.net > 0
  ),
  top as (select * from p order by p.first_prepaid desc, p.number desc limit v_limit)
  select jsonb_build_object(
    'count', (select count(*) from p),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
          'number', t.number, 'client', c.full_name, 'owner', pr.full_name, 'date', t.first_prepaid, 'net', t.net)
        order by t.first_prepaid desc, t.number desc)
      from top t
      left join public.contacts c on c.id = t.contact_id
      left join public.profiles pr on pr.id = t.owner_id), '[]'::jsonb)
  ) into v_prepaid;

  return jsonb_build_object(
    'employee', v_employee,
    'limit', v_limit,
    'won', v_won,
    'cash', v_cash,
    'excluded', v_excluded,
    'leads', v_leads,
    'prepaid', v_prepaid
  );
end
$$;
revoke all on function public.rpt_erp_breakdown(uuid, date, date) from public, anon;
grant execute on function public.rpt_erp_breakdown(uuid, date, date) to authenticated, service_role;
