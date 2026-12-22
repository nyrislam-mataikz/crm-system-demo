-- 07.12: «Поступления» в ERP — настоящие деньги, как в отчёте «Продажи» CRM (rpt_sales).
-- Было: сумма всех строк оплат за период, включая отмену ошибочной оплаты (сторно). Отмена ложилась минусом в месяц,
-- когда её внесли, а сама ошибочная оплата оставалась в прошлом месяце: 01.12 отменили оплату от 24.11 на 740 000 —
-- в декабре вышло «−180 000», а ноябрь был завышен на 740 000.
-- Стало: оплата, отменённая как ошибочная, не считается нигде — ни она, ни её отмена. Возврат клиенту (refund) —
-- настоящие деньги: минусом в день возврата.
-- Закрытые расчётные листы — снимки, их это не меняет (на 07.12 закрытых листов нет).

-- Настоящие оплаты за период (дни по Алматы, включительно). Только чтение, SECURITY INVOKER: RLS как при обычном чтении.
create or replace function public.rpt_erp_cash(p_from date, p_to date)
returns table (id uuid, deal_id uuid, kind public.payment_kind, amount numeric, paid_on date, method public.payment_method)
language sql stable set search_path = '' as $$
  select pm.id, pm.deal_id, pm.kind, pm.amount, pm.paid_on, pm.method
  from public.deal_payments pm
  where pm.paid_on between p_from and p_to
    and pm.kind <> 'reversal'
    and not exists (select 1 from public.deal_payments r where r.reverses_payment_id = pm.id)
$$;
revoke all on function public.rpt_erp_cash(date, date) from public, anon;
grant execute on function public.rpt_erp_cash(date, date) to authenticated, service_role;

-- Показатели (как в 20261121000200), «Поступления» и «Лиды с предоплатой» — по настоящим оплатам.
create or replace function public.rpt_erp_metric(p_metric text, p_door_kind text, p_employee uuid, p_from date, p_to date)
returns numeric
language plpgsql stable set search_path = '' as $$
declare
  v_from timestamptz := p_from::timestamp at time zone 'Asia/Almaty';
  v_to timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Almaty';
  v numeric;
begin
  if p_metric = 'doors_produced' then
    return public.rpt_erp_doors_produced(p_from, p_to);
  elsif p_metric = 'leads_received' then
    select count(*) into v from public.lead_assignments a
    where (p_employee is null or a.profile_id = p_employee) and a.via <> 'returning' and a.assigned_at >= v_from and a.assigned_at < v_to;
    return v;
  elsif p_metric = 'leads_prepaid' then
    -- первая настоящая предоплата сделки пришла в периоде, и клиенту не вернули всё
    select count(*) into v
    from public.deals d
    join lateral (
      select min(pm.paid_on) filter (where pm.kind = 'prepayment') as first_prepaid, sum(pm.amount) as net
      from public.deal_payments pm
      where pm.deal_id = d.id and pm.kind <> 'reversal'
        and not exists (select 1 from public.deal_payments r where r.reverses_payment_id = pm.id)
    ) f on true
    where (p_employee is null or d.owner_id = p_employee) and d.archived_at is null
      and f.first_prepaid >= p_from and f.first_prepaid <= p_to and f.net > 0;
    return v;
  elsif p_metric = 'payments' then
    select coalesce(sum(c.amount), 0) into v
    from public.rpt_erp_cash(p_from, p_to) c join public.deals d on d.id = c.deal_id
    where d.owner_id = p_employee;
    return v;
  elsif p_metric = 'deals_won' then
    select count(*) into v from public.deals d
    where d.owner_id = p_employee and d.status = 'won' and d.archived_at is null and d.closed_at >= v_from and d.closed_at < v_to;
    return v;
  elsif p_metric in ('doors_sold', 'revenue_won') then
    select coalesce(sum(
      case
        when p_metric = 'doors_sold' and p_door_kind is null then dd.total
        when p_metric = 'doors_sold' then coalesce((dd.by_kind ->> p_door_kind)::numeric, 0)
        when p_door_kind is null then coalesce(d.amount, 0)
        -- деньги по виду дверей — доля суммы сделки по числу дверей этого вида
        when dd.total > 0 then round(coalesce(d.amount, 0) * coalesce((dd.by_kind ->> p_door_kind)::numeric, 0) / dd.total, 2)
        else 0
      end), 0) into v
    from public.deals d
    cross join lateral public.rpt_erp_deal_doors(d.id, d.doors_count) dd
    where d.owner_id = p_employee and d.status = 'won' and d.archived_at is null and d.closed_at >= v_from and d.closed_at < v_to;
    return v;
  end if;
  raise exception 'invalid' using errcode = '22023';
end
$$;

-- Финансы (как в 20261116000300), поступления — по настоящим оплатам; менеджер в списке и при одних возвратах.
create or replace function public.rpt_erp_finance(p_from date, p_to date)
returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_from timestamptz := p_from::timestamp at time zone 'Asia/Almaty';
  v_to timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Almaty';
  v_m0 date := date_trunc('month', p_from)::date;
  v_m1 date := date_trunc('month', p_to)::date;
begin
  if (select app.effective_role()) is distinct from 'admin' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'revenue_won', (select coalesce(sum(d.amount), 0) from public.deals d where d.status = 'won' and d.archived_at is null and d.closed_at >= v_from and d.closed_at < v_to),
    'deals_won', (select count(*) from public.deals d where d.status = 'won' and d.archived_at is null and d.closed_at >= v_from and d.closed_at < v_to),
    'doors_sold', (select coalesce(sum(dd.total), 0) from public.deals d cross join lateral public.rpt_erp_deal_doors(d.id, d.doors_count) dd
                   where d.status = 'won' and d.archived_at is null and d.closed_at >= v_from and d.closed_at < v_to),
    'doors_produced', public.rpt_erp_doors_produced(p_from, p_to),
    'payments', (select coalesce(sum(c.amount), 0) from public.rpt_erp_cash(p_from, p_to) c),
    'expenses', (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'name', x.name, 'place', x.place, 'kind', x.kind, 'sum', x.total) order by x.sort), '[]'::jsonb)
      from (
        select c.id, c.code, c.name, c.place, c.kind, c.sort, coalesce(sum(e.amount), 0) as total
        from public.erp_expense_categories c
        left join public.erp_expenses e on e.category_id = c.id and e.voided_at is null and e.spent_on between p_from and p_to
        where c.archived_at is null or exists (select 1 from public.erp_expenses e2 where e2.category_id = c.id and e2.voided_at is null and e2.spent_on between p_from and p_to)
        group by c.id, c.code, c.name, c.place, c.kind, c.sort
      ) x
    ),
    -- зарплата как стоимость труда: начислено (оклад + процент + бонус, до удержания авансов), закрытые листы +
    -- живой расчёт за ещё не закрытые месяцы; доля месяца — по дням периода в этом месяце
    'payroll', (
      select jsonb_build_object(
        'closed', coalesce(sum(x.closed), 0),
        'closed_count', coalesce(sum(x.closed_count), 0),
        'estimated', coalesce(sum(x.estimated), 0),
        'open_months', count(*) filter (where x.estimated > 0 or x.closed_count = 0)
      )
      from (
        select
          (select coalesce(sum(s.base_salary + s.commission + s.kpi_bonus), 0) from public.erp_payslips s where s.voided_at is null and s.period_month = m.m::date) * f.share as closed,
          (select count(*) from public.erp_payslips s where s.voided_at is null and s.period_month = m.m::date) as closed_count,
          (select coalesce(sum((public.rpt_erp_payslip_calc(p.id, m.m::date) ->> 'gross')::numeric), 0)
           from public.profiles p
           where p.role in ('admin', 'manager') and p.active
             and not exists (select 1 from public.erp_payslips s2 where s2.employee_id = p.id and s2.period_month = m.m::date and s2.voided_at is null)
             and exists (select 1 from public.erp_compensation k where k.employee_id = p.id)) * f.share as estimated
        from generate_series(v_m0, v_m1, interval '1 month') m(m)
        cross join lateral (
          select (least((m.m + interval '1 month')::date - 1, p_to) - greatest(m.m::date, p_from) + 1)::numeric
               / ((m.m + interval '1 month')::date - m.m::date) as share
        ) f
      ) x
    ),
    'managers', (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'revenue_won', x.rev, 'deals_won', x.won, 'payments', x.pay) order by x.rev desc, x.name), '[]'::jsonb)
      from (
        select p.id, p.full_name as name,
          (select coalesce(sum(d.amount), 0) from public.deals d where d.owner_id = p.id and d.status = 'won' and d.archived_at is null and d.closed_at >= v_from and d.closed_at < v_to) as rev,
          (select count(*) from public.deals d where d.owner_id = p.id and d.status = 'won' and d.archived_at is null and d.closed_at >= v_from and d.closed_at < v_to) as won,
          (select coalesce(sum(c.amount), 0) from public.rpt_erp_cash(p_from, p_to) c join public.deals d on d.id = c.deal_id where d.owner_id = p.id) as pay
        from public.profiles p
        where p.role in ('admin', 'manager') and p.team = 'sales'
      ) x
      where x.rev > 0 or x.won > 0 or x.pay <> 0
    ),
    'months', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'month', to_char(m.m, 'YYYY-MM-DD'),
        'revenue_won', (select coalesce(sum(d.amount), 0) from public.deals d where d.status = 'won' and d.archived_at is null
                        and d.closed_at >= greatest(m.m::date, p_from)::timestamp at time zone 'Asia/Almaty'
                        and d.closed_at < (least((m.m + interval '1 month')::date, p_to + 1))::timestamp at time zone 'Asia/Almaty'),
        'payments', (select coalesce(sum(c.amount), 0) from public.rpt_erp_cash(greatest(m.m::date, p_from), least((m.m + interval '1 month')::date - 1, p_to)) c),
        'expenses', (select coalesce(sum(e.amount), 0) from public.erp_expenses e where e.voided_at is null
                     and e.spent_on >= greatest(m.m::date, p_from) and e.spent_on < least((m.m + interval '1 month')::date, p_to + 1)),
        'payroll', (select coalesce(sum(s.base_salary + s.commission + s.kpi_bonus), 0) from public.erp_payslips s where s.voided_at is null and s.period_month = m.m::date)
                   * ((least((m.m + interval '1 month')::date - 1, p_to) - greatest(m.m::date, p_from) + 1)::numeric / ((m.m + interval '1 month')::date - m.m::date))
      ) order by m.m), '[]'::jsonb)
      from generate_series(v_m0, v_m1, interval '1 month') m(m)
    )
  );
end
$$;
