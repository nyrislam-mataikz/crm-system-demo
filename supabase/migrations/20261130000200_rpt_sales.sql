-- 30.11: отчёт «Продажи» — настоящие продажи, по внесённой оплате (а не по переносу карточки в «Успешно»).
--  • Продажа — сделка, по которой внесена первая оплата (предоплата или доплата); дата продажи — дата этой оплаты.
--  • Оплата, отменённая как ошибочная (сторно), не считается нигде — ни она, ни сама отмена.
--  • Сделка, по которой клиенту всё вернули (оплачено − возвраты ≤ 0), — не продажа.
--  • «Поступило» — деньги за период по всем сделкам (и доплаты по прошлым продажам) минус возвраты.
-- Только чтение: STABLE и SECURITY INVOKER — менеджер видит свои сделки, руководитель — все (RLS как при обычном чтении).
-- Период — [p_from, p_to), дни по Алматы (как у остальных rpt_*). p_owner: null — все, иначе — сделки этого сотрудника.

create or replace function public.rpt_sales(p_from timestamptz, p_to timestamptz, p_owner uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_from date := (p_from at time zone 'Asia/Almaty')::date;
  v_to date := ((p_to - interval '1 microsecond') at time zone 'Asia/Almaty')::date;
  v_result jsonb;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'invalid' using errcode = '22023';
  end if;

  with pay as (
    -- настоящие деньги: без отменённых оплат и без самих отмен
    select pm.deal_id, pm.kind, pm.amount, pm.paid_on
    from public.deal_payments pm
    where pm.kind <> 'reversal'
      and not exists (select 1 from public.deal_payments r where r.reverses_payment_id = pm.id)
  ),
  per_deal as (
    select p.deal_id,
      min(p.paid_on) filter (where p.kind in ('prepayment', 'balance')) as first_paid_on,
      sum(p.amount) as net_paid
    from pay p
    group by p.deal_id
  ),
  sales as (
    select d.id, d.number, d.amount, d.owner_id, d.contact_id, d.stage_id, pd.first_paid_on, pd.net_paid
    from per_deal pd
    join public.deals d on d.id = pd.deal_id
    where pd.first_paid_on between v_from and v_to
      and pd.net_paid > 0
      and (p_owner is null or d.owner_id = p_owner)
  ),
  cash as (
    select d.owner_id, p.amount
    from pay p
    join public.deals d on d.id = p.deal_id
    where p.paid_on between v_from and v_to
      and (p_owner is null or d.owner_id = p_owner)
  ),
  per_owner as (
    select o.owner_id,
      (select count(*) from sales s where s.owner_id is not distinct from o.owner_id) as sales,
      (select coalesce(sum(s.amount), 0) from sales s where s.owner_id is not distinct from o.owner_id) as sales_sum,
      (select coalesce(sum(c.amount), 0) from cash c where c.owner_id is not distinct from o.owner_id) as received
    from (select owner_id from sales union select owner_id from cash) o
  )
  select jsonb_build_object(
    'totals', jsonb_build_object(
      'sales', (select count(*) from sales),
      'sales_sum', (select coalesce(sum(s.amount), 0) from sales s),
      'no_amount', (select count(*) from sales s where s.amount is null),
      'paid_by_sales', (select coalesce(sum(s.net_paid), 0) from sales s),
      'received', (select coalesce(sum(c.amount), 0) from cash c),
      'incoming', (select coalesce(sum(c.amount) filter (where c.amount > 0), 0) from cash c),
      'refunds', (select coalesce(-sum(c.amount) filter (where c.amount < 0), 0) from cash c)
    ),
    'managers', (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.owner_id, 'name', pr.full_name, 'sales', x.sales, 'sales_sum', x.sales_sum, 'received', x.received)
        order by x.sales desc, x.received desc, pr.full_name nulls last), '[]'::jsonb)
      from per_owner x
      left join public.profiles pr on pr.id = x.owner_id
      where x.sales > 0 or x.received <> 0
    ),
    'list', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'number', s.number, 'client', c.full_name, 'owner', pr.full_name, 'paid_on', s.first_paid_on,
          'amount', s.amount, 'paid', s.net_paid, 'stage', st.name, 'stage_color', st.color_key)
        order by s.first_paid_on desc, s.number desc), '[]'::jsonb)
      from (select * from sales order by first_paid_on desc, number desc limit 500) s
      left join public.contacts c on c.id = s.contact_id
      left join public.profiles pr on pr.id = s.owner_id
      left join public.pipeline_stages st on st.id = s.stage_id
    )
  ) into v_result;
  return v_result;
end
$$;

revoke all on function public.rpt_sales(timestamptz, timestamptz, uuid) from public, anon;
grant execute on function public.rpt_sales(timestamptz, timestamptz, uuid) to authenticated, service_role;
