-- План лидов в KPI (решение заказчика 21.11).
--  • Два новых показателя: «Полученные лиды» (новые заявки, доставшиеся менеджеру за месяц, — журнал lead_assignments,
--    повторные клиенты не считаются) и «Лиды с предоплатой» (сделки менеджера, по которым первая предоплата пришла
--    в этом месяце).
--  • Общий план (scope = sales_team): руководитель ставит одну цель на всех, например 500 лидов. Она делится поровну
--    между менеджерами, которые получают заявки («Получает новые заявки» в «Команде», отдел «Продажи»).
--  • Свой план менеджеру по тому же показателю заменяет его долю; остаток общего плана делится между остальными
--    (500, Рауану свой 100 → остальным двоим по 200). Ступени бонуса — из общего плана.
--  • Расчёт зарплаты подхватывает долю как обычный план (rpt_erp_plan_progress).

alter table public.erp_plans drop constraint erp_plans_scope_check;
alter table public.erp_plans add constraint erp_plans_scope_check check (scope in ('employee', 'workshop', 'sales_team'));
alter table public.erp_plans drop constraint erp_plans_metric_check;
alter table public.erp_plans add constraint erp_plans_metric_check
  check (metric in ('deals_won', 'doors_sold', 'revenue_won', 'payments', 'doors_produced', 'leads_received', 'leads_prepaid'));
alter table public.erp_plans add constraint erp_plans_team_metric_check
  check (scope <> 'sales_team' or metric in ('leads_received', 'leads_prepaid'));

-- общий план видят и менеджеры (из него — их доля в «Моём плане»)
drop policy erp_plans_select on public.erp_plans;
create policy erp_plans_select on public.erp_plans for select to authenticated
  using (
    (select app.effective_role()) = 'admin'
    or (
      (select app.effective_role()) = 'manager'
      and (employee_id = (select auth.uid()) or scope = 'sales_team' or (scope = 'workshop' and (select app.sees_all_deals())))
    )
  );

-- Доля менеджера в общем плане: (цель − свои планы участников) / (участники без своего плана), округлённо до целого.
-- null — не участник, у него свой план по этому показателю, или делить нечего. Считает от имени владельца базы (менеджер
-- не видит чужие планы), отдаёт только число: руководителю — любому, менеджеру — только про себя.
create or replace function app.erp_team_share(p_plan uuid, p_employee uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  with t as (
    select x.id, x.period_month, x.metric, x.target from public.erp_plans x
    where x.id = p_plan and x.scope = 'sales_team' and x.archived_at is null
  ),
  members as (
    select p.id from public.profiles p where p.active and p.role = 'manager' and p.team = 'sales' and p.auto_assign
  ),
  own as (
    select i.employee_id, i.target from public.erp_plans i join t on i.period_month = t.period_month and i.metric = t.metric
    where i.scope = 'employee' and i.archived_at is null and i.employee_id in (select id from members)
  ),
  calc as (
    select t.target - coalesce((select sum(o.target) from own o), 0) as rest,
           (select count(*) from members) - (select count(*) from own) as n
    from t
  )
  select case when c.n > 0 and c.rest > 0 then greatest(round(c.rest / c.n), 1) end
  from calc c
  where ((select app.effective_role()) = 'admin' or p_employee = (select auth.uid()))
    and p_employee in (select id from members)
    and p_employee not in (select employee_id from own)
$$;
revoke all on function app.erp_team_share(uuid, uuid) from public;
grant execute on function app.erp_team_share(uuid, uuid) to authenticated, service_role;

-- Показатели: + полученные лиды, + лиды с предоплатой (p_employee null — по всей компании, для общего плана).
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
    select count(*) into v
    from public.deals d
    join lateral (
      select min(pm.paid_on) filter (where pm.kind = 'prepayment') as first_prepaid, sum(pm.amount) as net
      from public.deal_payments pm where pm.deal_id = d.id
    ) f on true
    where (p_employee is null or d.owner_id = p_employee) and d.archived_at is null
      and f.first_prepaid >= p_from and f.first_prepaid <= p_to and f.net > 0;
    return v;
  elsif p_metric = 'payments' then
    select coalesce(sum(pm.amount), 0) into v
    from public.deal_payments pm join public.deals d on d.id = pm.deal_id
    where d.owner_id = p_employee and pm.paid_on >= p_from and pm.paid_on <= p_to;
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

-- Планы сотрудника за месяц с прогрессом и бонусом: свои + доля в общем плане (shared, team_target — вся цель).
create or replace function public.rpt_erp_plan_progress(p_employee uuid, p_month date)
returns jsonb
language sql stable set search_path = '' as $$
  with bounds as (select p_month as f, (p_month + interval '1 month' - interval '1 day')::date as t),
  rev as (select public.rpt_erp_metric('revenue_won', null, p_employee, b.f, b.t) as v from bounds b),
  src as (
    select p.id, p.metric, p.door_kind, p.target, p.title, p.tiers, p.version, false as shared, null::numeric as team_target
    from public.erp_plans p
    where p.employee_id = p_employee and p.period_month = p_month and p.archived_at is null
    union all
    select tp.id, tp.metric, null, s.share, tp.title, tp.tiers, tp.version, true, tp.target
    from public.erp_plans tp
    cross join lateral (select app.erp_team_share(tp.id, p_employee) as share) s
    where tp.scope = 'sales_team' and tp.period_month = p_month and tp.archived_at is null and s.share is not null
  ),
  pl as (
    select src.*, public.rpt_erp_metric(src.metric, src.door_kind, p_employee, b.f, b.t) as achieved
    from src, bounds b
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', pl.id, 'metric', pl.metric, 'door_kind', pl.door_kind, 'target', pl.target, 'title', pl.title, 'version', pl.version,
    'shared', pl.shared, 'team_target', pl.team_target,
    'achieved', pl.achieved,
    'percent', round(pl.achieved * 100 / pl.target, 1),
    'reached', public.rpt_erp_tier_bonus(pl.tiers, pl.achieved * 100 / pl.target, (select v from rev)),
    'tiers', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'threshold_percent', (t ->> 'threshold_percent')::numeric,
        'reward_kind', t ->> 'reward_kind',
        'reward_value', (t ->> 'reward_value')::numeric,
        'target_value', round(pl.target * (t ->> 'threshold_percent')::numeric / 100, 2),
        'bonus', case when t ->> 'reward_kind' = 'fixed' then (t ->> 'reward_value')::numeric
                      else round(greatest((select v from rev), 0) * (t ->> 'reward_value')::numeric / 100, 2) end,
        'reached', (t ->> 'threshold_percent')::numeric <= pl.achieved * 100 / pl.target
      ) order by (t ->> 'threshold_percent')::numeric), '[]'::jsonb)
      from jsonb_array_elements(pl.tiers) t
    )
  ) order by pl.shared, pl.metric, pl.door_kind), '[]'::jsonb)
  from pl
$$;

-- Общие планы месяца (руководитель): цель, сколько всего по компании, и как цель разошлась по менеджерам.
create or replace function public.rpt_erp_team_plans(p_month date)
returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_to date := (p_month + interval '1 month' - interval '1 day')::date;
begin
  if (select app.effective_role()) is distinct from 'admin' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'metric', t.metric, 'target', t.target, 'title', t.title, 'version', t.version,
    'tiers', t.tiers,
    'achieved', a.v,
    'percent', round(a.v * 100 / t.target, 1),
    'members', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.full_name,
        'target', coalesce(app.erp_team_share(t.id, p.id), (
          select i.target from public.erp_plans i
          where i.employee_id = p.id and i.scope = 'employee' and i.period_month = t.period_month and i.metric = t.metric and i.archived_at is null
        )),
        'own', exists (
          select 1 from public.erp_plans i
          where i.employee_id = p.id and i.scope = 'employee' and i.period_month = t.period_month and i.metric = t.metric and i.archived_at is null
        )
      ) order by p.full_name), '[]'::jsonb)
      from public.profiles p
      where p.active and p.role = 'manager' and p.team = 'sales' and p.auto_assign
    )
  ) order by t.metric), '[]'::jsonb)
  from public.erp_plans t
  cross join lateral (select public.rpt_erp_metric(t.metric, null, null, p_month, v_to) as v) a
  where t.scope = 'sales_team' and t.period_month = p_month and t.archived_at is null);
end
$$;
grant execute on function public.rpt_erp_team_plans(date) to authenticated, service_role;
