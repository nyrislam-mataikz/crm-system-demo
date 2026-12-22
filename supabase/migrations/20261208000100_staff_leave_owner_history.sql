-- 08.12: сотрудник ушёл или на больничном (решение руководства: «исправь все эти места» + массовые действия со сделками).
--  1. Дата отключения сотрудника (profiles.deactivated_at). Отключённый остаётся в «Зарплате», KPI, финансах и в общем
--     плане лидов за месяц ухода и раньше — пока руководитель не закроет его последний месяц. Раньше он пропадал из
--     «Зарплаты» сразу после отключения, а его доля общего плана переходила на остальных задним числом.
--  2. Деньги и сделки — тому, кто вёл сделку в тот момент, а не нынешнему ответственному. Раньше передача сделки
--     (больничный, увольнение) переносила к новому ответственному и прошлые оплаты, и успешные сделки — с процентом.
--     История смены ответственного уже пишется в ленту сделки (deal_events, «owner_changed») — по ней и считаем:
--       • оплата — ответственному на день оплаты (если оплату внесли позже — на конец дня оплаты, если раньше —
--         на момент внесения);
--       • успешная сделка, выручка, двери — ответственному на момент перевода в «Успешно»;
--       • лид с предоплатой — ответственному на день первой предоплаты.
--     История учитывается с 01.12.2026: в ноябре шла раздача старых сделок из amoCRM («Общие»), там правило
--     пересчитало бы задним числом 4 оплаты на 8,7 млн. Всё, что было раньше 01.12, засчитано тому, кто вёл сделку
--     на 01.12 — на день выкладки это ровно нынешние цифры (сверено на рабочей базе: ни одна оплата и ни одна
--     успешная сделка не сменили менеджера).
--  3. Передача сделок одной командой (svc_transfer_deals): выбранные или все открытые сделки сотрудника — другому.
--     Открытые задачи уходят вместе со сделкой (как и раньше при смене ответственного), новому ответственному —
--     одно уведомление вместо десятков.
--  4. Исправлено: при закрытии месяца в «Зарплате» (от имени сервера) доля общего плана лидов не находилась —
--     бонус по общему плану выпал бы из расчётного листа.

-- ── 1. Дата отключения ──
alter table public.profiles add column deactivated_at timestamptz;
comment on column public.profiles.deactivated_at is
  'Когда отключили. Ставит и снимает только база (при смене active). Сотрудник остаётся в «Зарплате», KPI и общем плане за месяц ухода и раньше.';
-- отчёты rpt_* (SECURITY INVOKER) читают её от имени пользователя; строки профилей и так видны руководителю и менеджерам
grant select (deactivated_at) on public.profiles to authenticated;

-- Прошлые отключения — из журнала (на 08.12 у обоих отключённых есть запись); без записи — дата последнего изменения.
-- Служебная разметка: без смены версии и «изменено» (иначе открытая форма сотрудника получила бы конфликт версий).
alter table public.profiles disable trigger profiles_touch;
alter table public.profiles disable trigger profiles_version;
update public.profiles p
set deactivated_at = coalesce((
  select max(a.occurred_at) from public.audit_log a
  where a.table_name = 'profiles' and a.record_id = p.id::text
    and (a.action = 'user.deactivated' or (a.action = 'update' and 'active' = any (a.changed_fields) and a.new_data ->> 'active' = 'false'))
), p.updated_at)
where not p.active;
alter table public.profiles enable trigger profiles_touch;
alter table public.profiles enable trigger profiles_version;

create or replace function app.tg_profiles_deactivated() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.deactivated_at := case when new.active then null else now() end;
  elsif new.active is distinct from old.active then
    new.deactivated_at := case when new.active then null else now() end;
  else
    new.deactivated_at := old.deactivated_at; -- вручную не меняется
  end if;
  return new;
end
$$;
create trigger profiles_deactivated before insert or update on public.profiles
  for each row execute function app.tg_profiles_deactivated();

-- ── 2. Кто вёл сделку ──

-- Ответственный сделки на момент p_at по ленте сделки. Последняя смена до p_at → кому передали; смен до p_at не было,
-- а после были → у кого забрали первой сменой; смен не было вовсе → нынешний ответственный.
-- Раньше 01.12.2026 — ответственный на 01.12 (см. шапку). SECURITY INVOKER: менеджер — по видимым ему сделкам.
create or replace function public.rpt_credited_owner(p_deal uuid, p_at timestamptz) returns uuid
language sql stable set search_path = '' as $$
  with t as (select greatest(p_at, timestamptz '2026-12-01 00:00:00+05') as at)
  select case
    when lb.found then lb.owner_to
    when fa.found then fa.owner_from
    else d.owner_id
  end
  from public.deals d
  cross join t
  left join lateral (
    select true as found, (e.payload ->> 'to')::uuid as owner_to
    from public.deal_events e
    where e.deal_id = d.id and e.kind = 'owner_changed' and e.occurred_at <= t.at
    order by e.occurred_at desc, e.id desc limit 1
  ) lb on true
  left join lateral (
    select true as found, (e.payload ->> 'from')::uuid as owner_from
    from public.deal_events e
    where e.deal_id = d.id and e.kind = 'owner_changed' and e.occurred_at > t.at
    order by e.occurred_at, e.id limit 1
  ) fa on true
  where d.id = p_deal
$$;

-- Чья оплата: ответственный на день оплаты. Внесли позже дня оплаты — на конец того дня; раньше — на момент внесения.
create or replace function public.rpt_payment_owner(p_deal uuid, p_paid_on date, p_created timestamptz) returns uuid
language sql stable set search_path = '' as $$
  select public.rpt_credited_owner(p_deal, least(p_created, (p_paid_on + 1)::timestamp at time zone 'Asia/Almaty'))
$$;

-- Настоящие оплаты за период (как rpt_erp_cash) — и кому каждая засчитана.
create or replace function public.rpt_erp_cash_by_owner(p_from date, p_to date)
returns table (id uuid, deal_id uuid, kind public.payment_kind, amount numeric, paid_on date, method public.payment_method, owner_id uuid)
language sql stable set search_path = '' as $$
  select pm.id, pm.deal_id, pm.kind, pm.amount, pm.paid_on, pm.method, public.rpt_payment_owner(pm.deal_id, pm.paid_on, pm.created_at)
  from public.deal_payments pm
  where pm.paid_on between p_from and p_to
    and pm.kind <> 'reversal'
    and not exists (select 1 from public.deal_payments r where r.reverses_payment_id = pm.id)
$$;

-- Первая настоящая предоплата сделки (дата, когда внесли) и сколько осталось за клиентом после возвратов.
create or replace function public.rpt_deal_first_prepayment(p_deal uuid)
returns table (paid_on date, created_at timestamptz, net numeric)
language sql stable set search_path = '' as $$
  select
    (array_agg(pm.paid_on order by pm.paid_on, pm.created_at) filter (where pm.kind = 'prepayment'))[1],
    (array_agg(pm.created_at order by pm.paid_on, pm.created_at) filter (where pm.kind = 'prepayment'))[1],
    sum(pm.amount)
  from public.deal_payments pm
  where pm.deal_id = p_deal and pm.kind <> 'reversal'
    and not exists (select 1 from public.deal_payments r where r.reverses_payment_id = pm.id)
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.rpt_credited_owner(uuid, timestamptz)',
    'public.rpt_payment_owner(uuid, date, timestamptz)',
    'public.rpt_erp_cash_by_owner(date, date)',
    'public.rpt_deal_first_prepayment(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end
$$;

-- Вызов от имени сервера (service_role) или напрямую в базе (миграции, проверки) — не от пользователя.
create or replace function app.is_service_call() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') = 'service_role'
      or (nullif(current_setting('request.jwt.claims', true), '') is null and session_user = 'postgres')
$$;
revoke all on function app.is_service_call() from public;

-- Показатели планов и зарплаты. Считает от имени владельца базы: менеджер не видит сделки, которые от него передали,
-- а заработанное на них — его. Отдаёт только число: руководителю и серверу — о ком угодно, менеджеру — о себе.
create or replace function app.erp_metric(p_metric text, p_door_kind text, p_employee uuid, p_from date, p_to date)
returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare
  v_from timestamptz := p_from::timestamp at time zone 'Asia/Almaty';
  v_to timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Almaty';
  v numeric;
begin
  if not ((select app.effective_role()) = 'admin' or (p_employee is not null and p_employee = (select auth.uid())) or app.is_service_call()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'invalid' using errcode = '22023';
  end if;

  if p_metric = 'leads_received' then
    -- журнал раздачи и так хранит, кому досталась заявка
    select count(*) into v from public.lead_assignments a
    where (p_employee is null or a.profile_id = p_employee) and a.via <> 'returning' and a.assigned_at >= v_from and a.assigned_at < v_to;
    return v;
  elsif p_metric = 'leads_prepaid' then
    -- первая настоящая предоплата сделки пришла в периоде, клиенту не вернули всё; засчитана ведущему на день предоплаты
    select count(*) into v
    from public.deals d
    cross join lateral public.rpt_deal_first_prepayment(d.id) f
    where d.id in (select pm.deal_id from public.deal_payments pm where pm.kind = 'prepayment' and pm.paid_on between p_from and p_to)
      and d.archived_at is null
      and f.paid_on between p_from and p_to and f.net > 0
      and (p_employee is null or public.rpt_payment_owner(d.id, f.paid_on, f.created_at) = p_employee);
    return v;
  elsif p_metric = 'payments' then
    select coalesce(sum(c.amount), 0) into v from public.rpt_erp_cash_by_owner(p_from, p_to) c where c.owner_id = p_employee;
    return v;
  elsif p_metric = 'deals_won' then
    select count(*) into v from public.deals d
    where d.status = 'won' and d.archived_at is null and d.closed_at >= v_from and d.closed_at < v_to
      and public.rpt_credited_owner(d.id, d.closed_at) = p_employee;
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
    where d.status = 'won' and d.archived_at is null and d.closed_at >= v_from and d.closed_at < v_to
      and public.rpt_credited_owner(d.id, d.closed_at) = p_employee;
    return v;
  end if;
  raise exception 'invalid' using errcode = '22023';
end
$$;
revoke all on function app.erp_metric(text, text, uuid, date, date) from public;
grant execute on function app.erp_metric(text, text, uuid, date, date) to authenticated, service_role;

create or replace function public.rpt_erp_metric(p_metric text, p_door_kind text, p_employee uuid, p_from date, p_to date)
returns numeric
language plpgsql stable set search_path = '' as $$
begin
  if p_metric = 'doors_produced' then
    return public.rpt_erp_doors_produced(p_from, p_to);
  end if;
  return app.erp_metric(p_metric, p_door_kind, p_employee, p_from, p_to);
end
$$;

-- ── 1. Общий план лидов: участник — и тот, кого отключили в этом месяце или позже ──
-- (иначе после ухода сотрудника доли остальных за прошлые месяцы выросли бы задним числом).
-- Исправлено: сервер (закрытие месяца в «Зарплате») тоже получает долю.
create or replace function app.erp_team_share(p_plan uuid, p_employee uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  with t as (
    select x.id, x.period_month, x.metric, x.target from public.erp_plans x
    where x.id = p_plan and x.scope = 'sales_team' and x.archived_at is null
  ),
  members as (
    select p.id from public.profiles p, t
    where p.role = 'manager' and p.team = 'sales' and p.auto_assign
      and (p.active or p.deactivated_at >= t.period_month::timestamp at time zone 'Asia/Almaty')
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
  where ((select app.effective_role()) = 'admin' or p_employee = (select auth.uid()) or app.is_service_call())
    and p_employee in (select id from members)
    and p_employee not in (select employee_id from own)
$$;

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
        'id', p.id, 'name', p.full_name, 'active', p.active,
        'target', coalesce(app.erp_team_share(t.id, p.id), (
          select i.target from public.erp_plans i
          where i.employee_id = p.id and i.scope = 'employee' and i.period_month = t.period_month and i.metric = t.metric and i.archived_at is null
        )),
        'own', exists (
          select 1 from public.erp_plans i
          where i.employee_id = p.id and i.scope = 'employee' and i.period_month = t.period_month and i.metric = t.metric and i.archived_at is null
        )
      ) order by p.active desc, p.full_name), '[]'::jsonb)
      from public.profiles p
      where p.role = 'manager' and p.team = 'sales' and p.auto_assign
        and (p.active or p.deactivated_at >= t.period_month::timestamp at time zone 'Asia/Almaty')
    )
  ) order by t.metric), '[]'::jsonb)
  from public.erp_plans t
  cross join lateral (select public.rpt_erp_metric(t.metric, null, null, p_month, v_to) as v) a
  where t.scope = 'sales_team' and t.period_month = p_month and t.archived_at is null);
end
$$;

-- KPI: отключённый — за месяц ухода и раньше.
create or replace function public.rpt_erp_kpi(p_month date)
returns jsonb
language plpgsql stable set search_path = '' as $$
begin
  if (select app.effective_role()) is distinct from 'admin' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id, 'name', p.full_name, 'active', p.active, 'role', p.role,
    'plans', public.rpt_erp_plan_progress(p.id, p_month)
  ) order by p.active desc, p.full_name), '[]'::jsonb)
  from public.profiles p
  where p.role in ('admin', 'manager') and p.team = 'sales'
    and (p.active
         or p.deactivated_at >= p_month::timestamp at time zone 'Asia/Almaty'
         or exists (select 1 from public.erp_plans x where x.employee_id = p.id and x.period_month = p_month and x.archived_at is null)));
end
$$;

-- Зарплата: отключённый — за месяц ухода и раньше (если ему задан оклад/процент), и всегда — с закрытым листом.
create or replace function public.rpt_erp_payroll(p_month date)
returns jsonb
language plpgsql stable set search_path = '' as $$
begin
  if (select app.effective_role()) is distinct from 'admin' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id, 'name', p.full_name, 'active', p.active, 'role', p.role, 'team', p.team,
    'deactivated_on', to_char(p.deactivated_at at time zone 'Asia/Almaty', 'YYYY-MM-DD'),
    'calc', public.rpt_erp_payslip_calc(p.id, p_month),
    'payslip', (
      select jsonb_build_object('id', s.id, 'base_salary', s.base_salary, 'commission', s.commission, 'kpi_bonus', s.kpi_bonus,
        'commission_percent', s.commission_percent, 'commission_basis', s.commission_basis, 'commission_base_amount', s.commission_base_amount,
        'advances_outstanding', s.advances_outstanding, 'advance_deducted', s.advance_deducted, 'total', s.total, 'closed_at', s.closed_at,
        'plans', coalesce(s.detail -> 'plans', '[]'::jsonb))
      from public.erp_payslips s where s.employee_id = p.id and s.period_month = p_month and s.voided_at is null
    ),
    'compensation', (
      select jsonb_build_object('id', k.id, 'effective_from', k.effective_from, 'base_salary', k.base_salary, 'commission_percent', k.commission_percent,
        'commission_basis', k.commission_basis, 'note', k.note, 'version', k.version)
      from public.erp_compensation k where k.employee_id = p.id and k.effective_from <= (p_month + interval '1 month' - interval '1 day')::date
      order by k.effective_from desc limit 1
    ),
    'advances', (
      select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'paid_on', a.paid_on, 'amount', a.amount, 'comment', a.comment, 'reverses', a.reverses_advance_id,
        'reversed', exists (select 1 from public.erp_advances r where r.reverses_advance_id = a.id)) order by a.paid_on desc, a.created_at desc), '[]'::jsonb)
      from public.erp_advances a where a.employee_id = p.id and a.paid_on >= p_month and a.paid_on < (p_month + interval '1 month')::date
    )
  ) order by p.active desc, p.full_name), '[]'::jsonb)
  from public.profiles p
  where p.role in ('admin', 'manager')
    and (p.active
         or exists (select 1 from public.erp_payslips s where s.employee_id = p.id and s.period_month = p_month and s.voided_at is null)
         or (p.deactivated_at >= p_month::timestamp at time zone 'Asia/Almaty'
             and exists (select 1 from public.erp_compensation k where k.employee_id = p.id and k.effective_from < (p_month + interval '1 month')::date))));
end
$$;

-- Финансы (как в 20261207000100): по менеджерам — кто вёл сделку; зарплата — и отключённых за месяц ухода и раньше.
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
           where p.role in ('admin', 'manager')
             and (p.active or p.deactivated_at >= m.m::timestamp at time zone 'Asia/Almaty')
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
      with won as (
        select public.rpt_credited_owner(d.id, d.closed_at) as owner_id, d.amount
        from public.deals d
        where d.status = 'won' and d.archived_at is null and d.closed_at >= v_from and d.closed_at < v_to
      ),
      cash as (select c.owner_id, c.amount from public.rpt_erp_cash_by_owner(p_from, p_to) c),
      x as (
        select p.id, p.full_name as name,
          (select coalesce(sum(w.amount), 0) from won w where w.owner_id = p.id) as rev,
          (select count(*) from won w where w.owner_id = p.id) as won,
          (select coalesce(sum(c.amount), 0) from cash c where c.owner_id = p.id) as pay
        from public.profiles p
        where p.role in ('admin', 'manager') and p.team = 'sales'
      )
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'revenue_won', x.rev, 'deals_won', x.won, 'payments', x.pay) order by x.rev desc, x.name), '[]'::jsonb)
      from x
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

-- Расшифровка (как в 20261207000200): строки — тому, кто вёл сделку (как в показателях), «owner_now» — у кого сделка
-- сейчас, если её с тех пор передали.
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
  with w0 as (
    select d.id, d.number, d.title, d.amount, d.closed_at, d.owner_id as owner_now, d.contact_id, dd.total as doors, dd.by_kind,
           public.rpt_credited_owner(d.id, d.closed_at) as owner_id
    from public.deals d
    cross join lateral public.rpt_erp_deal_doors(d.id, d.doors_count) dd
    where d.status = 'won' and d.archived_at is null and d.closed_at >= v_from and d.closed_at < v_to
  ),
  w as (select * from w0 where p_employee is null or w0.owner_id = p_employee),
  top as (select * from w order by w.closed_at desc, w.number desc limit v_limit)
  select jsonb_build_object(
    'count', (select count(*) from w),
    'amount', (select coalesce(sum(w.amount), 0) from w),
    'doors', (select coalesce(sum(w.doors), 0) from w),
    'no_amount', (select count(*) from w where w.amount is null),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
          'number', t.number, 'title', t.title, 'client', c.full_name, 'owner', pr.full_name,
          'owner_now', case when t.owner_now is distinct from t.owner_id then coalesce(pn.full_name, '—') end,
          'date', to_char(t.closed_at at time zone 'Asia/Almaty', 'YYYY-MM-DD'),
          'amount', t.amount, 'doors', t.doors, 'by_kind', t.by_kind)
        order by t.closed_at desc, t.number desc)
      from top t
      left join public.contacts c on c.id = t.contact_id
      left join public.profiles pr on pr.id = t.owner_id
      left join public.profiles pn on pn.id = t.owner_now), '[]'::jsonb)
  ) into v_won;

  -- поступления (настоящие оплаты)
  with k as (
    select c.id, c.kind, c.amount, c.paid_on, c.method, c.owner_id, d.number, d.contact_id, d.owner_id as owner_now
    from public.rpt_erp_cash_by_owner(p_from, p_to) c
    join public.deals d on d.id = c.deal_id
    where p_employee is null or c.owner_id = p_employee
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
          'owner_now', case when t.owner_now is distinct from t.owner_id then coalesce(pn.full_name, '—') end,
          'date', t.paid_on, 'kind', t.kind, 'method', t.method, 'amount', t.amount)
        order by t.paid_on desc, t.number desc, t.id)
      from top t
      left join public.contacts c on c.id = t.contact_id
      left join public.profiles pr on pr.id = t.owner_id
      left join public.profiles pn on pn.id = t.owner_now), '[]'::jsonb)
  ) into v_cash;

  -- не считаются: ошибочные оплаты (отменены) и сами отмены, внесённые в периоде
  with x0 as (
    select pm.id, pm.kind, pm.amount, pm.paid_on, pm.comment, d.number, d.contact_id,
           public.rpt_payment_owner(pm.deal_id, pm.paid_on, pm.created_at) as owner_id,
           o.paid_on as reverses_paid_on, rv.paid_on as reversed_on, rv.comment as reversed_reason
    from public.deal_payments pm
    join public.deals d on d.id = pm.deal_id
    left join public.deal_payments o on o.id = pm.reverses_payment_id
    left join public.deal_payments rv on rv.reverses_payment_id = pm.id
    where pm.paid_on between p_from and p_to
      and (pm.kind = 'reversal' or rv.id is not null)
  ),
  x as (select * from x0 where p_employee is null or x0.owner_id = p_employee),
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

  -- полученные лиды (итог — как показатель: по журналу, без соединения со сделками)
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
  with p0 as (
    select d.id, d.number, d.contact_id, d.owner_id as owner_now, f.paid_on as first_prepaid, f.net,
           public.rpt_payment_owner(d.id, f.paid_on, f.created_at) as owner_id
    from public.deals d
    cross join lateral public.rpt_deal_first_prepayment(d.id) f
    where d.id in (select pm.deal_id from public.deal_payments pm where pm.kind = 'prepayment' and pm.paid_on between p_from and p_to)
      and d.archived_at is null
      and f.paid_on between p_from and p_to and f.net > 0
  ),
  p as (select * from p0 where p_employee is null or p0.owner_id = p_employee),
  top as (select * from p order by p.first_prepaid desc, p.number desc limit v_limit)
  select jsonb_build_object(
    'count', (select count(*) from p),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
          'number', t.number, 'client', c.full_name, 'owner', pr.full_name,
          'owner_now', case when t.owner_now is distinct from t.owner_id then coalesce(pn.full_name, '—') end,
          'date', t.first_prepaid, 'net', t.net)
        order by t.first_prepaid desc, t.number desc)
      from top t
      left join public.contacts c on c.id = t.contact_id
      left join public.profiles pr on pr.id = t.owner_id
      left join public.profiles pn on pn.id = t.owner_now), '[]'::jsonb)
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

-- Отчёт CRM «Продажи» (как в 20261130000200): продажа и деньги — тому, кто вёл сделку в день оплаты.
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
    select pm.deal_id, pm.kind, pm.amount, pm.paid_on, pm.created_at
    from public.deal_payments pm
    where pm.kind <> 'reversal'
      and not exists (select 1 from public.deal_payments r where r.reverses_payment_id = pm.id)
  ),
  per_deal as (
    select p.deal_id,
      min(p.paid_on) filter (where p.kind in ('prepayment', 'balance')) as first_paid_on,
      (array_agg(p.created_at order by p.paid_on, p.created_at) filter (where p.kind in ('prepayment', 'balance')))[1] as first_created,
      sum(p.amount) as net_paid
    from pay p
    group by p.deal_id
  ),
  sales0 as (
    select d.id, d.number, d.amount, d.contact_id, d.stage_id, pd.first_paid_on, pd.net_paid,
      public.rpt_payment_owner(d.id, pd.first_paid_on, pd.first_created) as owner_id
    from per_deal pd
    join public.deals d on d.id = pd.deal_id
    where pd.first_paid_on between v_from and v_to
      and pd.net_paid > 0
  ),
  sales as (select * from sales0 s where p_owner is null or s.owner_id = p_owner),
  cash0 as (
    select public.rpt_payment_owner(p.deal_id, p.paid_on, p.created_at) as owner_id, p.amount
    from pay p
    where p.paid_on between v_from and v_to
  ),
  cash as (select * from cash0 c where p_owner is null or c.owner_id = p_owner),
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

-- ── 3. Передача сделок ──

-- «Вам передали сделку» (как в 20261113000200) — кроме передачи пачкой: о ней одно общее уведомление.
create or replace function app.tg_deals_owner_notify() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_actor uuid := app.actor_id();
  v_new_lead boolean;
  v_contact text;
begin
  if app.is_import() or new.owner_id is null or new.owner_id is not distinct from v_actor or new.archived_at is not null
     or (tg_op = 'UPDATE' and new.owner_id is not distinct from old.owner_id)
     or coalesce(current_setting('app.bulk_transfer', true), '') = 'on' then
    return null;
  end if;
  -- взял сам («Взять в работу») — не уведомляем; назначил робот — «новая заявка»; передал коллега — «передали»
  v_new_lead := v_actor is null;
  select nullif(c.full_name, '') into v_contact from public.contacts c where c.id = new.contact_id;
  perform app.notify(
    new.owner_id,
    case when v_new_lead then 'lead_assigned' else 'deal_reassigned' end,
    new.id,
    case when v_new_lead then format('Новая заявка: сделка №%s', new.number) else format('Вам передали сделку №%s', new.number) end,
    coalesce(v_contact, nullif(new.title, '')),
    format('/deals/%s', new.number),
    format('own:%s:%s:%s', new.id, new.owner_id, extract(epoch from now())::bigint)
  );
  return null;
end
$$;

-- Передать сделки другому сотруднику: выбранные (p_deals) или все открытые сделки сотрудника p_from.
-- Сделка перестаёт быть общей; открытые задачи прежнего ответственного уходят вместе с ней (deals_owner_tasks);
-- деньги и успешные сделки, что были до передачи, остаются за прежним (rpt_credited_owner). Возвращает число сделок.
create or replace function public.svc_transfer_deals(p_actor uuid, p_deals uuid[], p_from uuid, p_to uuid) returns int
language plpgsql set search_path = '' as $$
declare
  v_count int;
  v_from_name text;
begin
  perform set_config('app.actor_id', p_actor::text, true);
  perform set_config('app.actor_kind', 'user', true);
  if (p_deals is null) = (p_from is null) or coalesce(cardinality(p_deals), 0) > 500 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_to and p.active and p.role in ('admin', 'manager')) then
    raise exception 'guard:transfer_target' using errcode = 'P0001';
  end if;
  if p_from = p_to then
    raise exception 'guard:transfer_same' using errcode = 'P0001';
  end if;

  perform set_config('app.bulk_transfer', 'on', true);
  with moved as (
    update public.deals d set owner_id = p_to, shared = false
    where d.archived_at is null
      and d.owner_id is distinct from p_to
      and case when p_deals is not null then d.id = any (p_deals) else d.owner_id = p_from and d.status = 'open' end
    returning d.id
  )
  select count(*) into v_count from moved;
  perform set_config('app.bulk_transfer', '', true);

  if v_count > 0 and p_to is distinct from p_actor then
    select p.full_name into v_from_name from public.profiles p where p.id = p_from;
    perform app.notify(p_to, 'deal_reassigned', null,
      format('Вам передали сделки: %s', v_count),
      case when v_from_name is not null then format('Сделки сотрудника %s', v_from_name) end,
      '/deals?owner=mine',
      format('bulk:%s:%s', p_to, gen_random_uuid()));
  end if;
  return v_count;
end
$$;
revoke all on function public.svc_transfer_deals(uuid, uuid[], uuid, uuid) from public, anon, authenticated;
grant execute on function public.svc_transfer_deals(uuid, uuid[], uuid, uuid) to service_role;
