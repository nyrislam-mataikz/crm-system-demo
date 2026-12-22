-- ERP (erp.demo-crm.example): планы и KPI сотрудников, оклад и процент, авансы, расчёт зарплаты, расходы (аренда,
-- коммунальные), цех (план дверей, станки и ресурс деталей).
-- Правила: деньги — numeric(14,2) в тенге; ничего не удаляется (архив / аннулирование); авансы и расчётные листы —
-- только добавление; все изменения — в журнале (app.tg_audit). Запись — только сервером (service_role) после проверки прав.

-- ── Настройка цеха: на каком этапе дверь считается изготовленной ──
alter table public.settings add column erp_workshop_done_stage text not null default 'w_packed'
  check (erp_workshop_done_stage ~ '^[a-z][a-z_]{1,39}$');
comment on column public.settings.erp_workshop_done_stage is
  'Код этапа, попадание сделки в который считается «двери изготовлены» (план цеха и ресурс деталей станков).';

-- Виды дверей — покрытия из бланка замера (app.valid_measurement_doors).
create or replace function app.erp_door_kinds() returns text[]
language sql immutable set search_path = '' as $$
  select array['veneer', 'pvc', 'primer', 'paint', 'mirror', 'bamboo']
$$;

-- ── Оклад и процент (история по датам: новая строка — с какой даты действует) ──
create table public.erp_compensation (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.profiles (id) on delete restrict,
  effective_from date not null,
  base_salary numeric(14, 2) not null default 0 check (base_salary >= 0),
  commission_percent numeric(5, 2) not null default 0 check (commission_percent between 0 and 100),
  -- от чего считается процент: поступления за месяц (деньги пришли) или сумма успешных сделок месяца
  commission_basis text not null default 'payments' check (commission_basis in ('payments', 'revenue_won')),
  currency char(3) not null default 'KZT' check (currency = 'KZT'),
  note text check (char_length(note) <= 500),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (employee_id, effective_from)
);
create index erp_compensation_employee_idx on public.erp_compensation (employee_id, effective_from desc);

create or replace function app.tg_erp_compensation_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.employee_id <> old.employee_id or new.created_by <> old.created_by or new.created_at <> old.created_at or new.currency <> old.currency then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger erp_compensation_guard before update on public.erp_compensation for each row execute function app.tg_erp_compensation_guard();
create trigger erp_compensation_touch before update on public.erp_compensation for each row execute function app.tg_touch_updated_at();
create trigger erp_compensation_version before update on public.erp_compensation for each row execute function app.tg_bump_version();
create trigger erp_compensation_no_delete before delete on public.erp_compensation for each row execute function app.tg_no_delete();
create trigger erp_compensation_audit after insert or update on public.erp_compensation for each row execute function app.tg_audit();

-- ── Планы (KPI) ──
-- Один план = одна цель на месяц: сотруднику (сделки, двери, деньги) или цеху (изготовленные двери).
-- Ступени (tiers) — jsonb: [{"threshold_percent": 100, "reward_kind": "fixed"|"percent", "reward_value": 50000}, …]
-- Бонус — за самую высокую достигнутую ступень; percent — процент от суммы успешных сделок сотрудника за месяц.
create or replace function app.erp_valid_tiers(p jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  t jsonb;
  k text;
  prev numeric := 0;
begin
  if p is null or jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 10 then
    return false;
  end if;
  for t in select value from jsonb_array_elements(p) loop
    if jsonb_typeof(t) <> 'object' then
      return false;
    end if;
    for k in select jsonb_object_keys(t) loop
      if k not in ('threshold_percent', 'reward_kind', 'reward_value') then
        return false;
      end if;
    end loop;
    -- все три ключа обязательны (без ключа сравнения дали бы NULL и проверка бы «прошла»)
    if not (t ? 'threshold_percent' and t ? 'reward_kind' and t ? 'reward_value') then
      return false;
    end if;
    if jsonb_typeof(t -> 'threshold_percent') is distinct from 'number' or jsonb_typeof(t -> 'reward_value') is distinct from 'number'
       or coalesce((t ->> 'reward_kind') in ('fixed', 'percent'), false) = false then
      return false;
    end if;
    -- ступени по возрастанию порога, без повторов; порог 1–1000 %, награда ≥ 0 (процент ≤ 100)
    if (t ->> 'threshold_percent')::numeric <= prev or (t ->> 'threshold_percent')::numeric > 1000 then
      return false;
    end if;
    if (t ->> 'reward_value')::numeric < 0 or (t ->> 'reward_value')::numeric > 999999999999
       or ((t ->> 'reward_kind') = 'percent' and (t ->> 'reward_value')::numeric > 100) then
      return false;
    end if;
    prev := (t ->> 'threshold_percent')::numeric;
  end loop;
  return true;
end
$$;

create table public.erp_plans (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('employee', 'workshop')),
  employee_id uuid references public.profiles (id) on delete restrict,
  period_month date not null check (period_month = date_trunc('month', period_month)::date),
  metric text not null check (metric in ('deals_won', 'doors_sold', 'revenue_won', 'payments', 'doors_produced')),
  door_kind text check (door_kind is null or door_kind = any (app.erp_door_kinds())),
  target numeric(14, 2) not null check (target > 0),
  title text check (char_length(title) <= 80),
  tiers jsonb not null default '[]'::jsonb check (app.erp_valid_tiers(tiers)),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  archived_at timestamptz,
  archived_by uuid references public.profiles (id),
  check ((scope = 'employee') = (employee_id is not null)),
  check ((scope = 'workshop') = (metric = 'doors_produced')),
  check (door_kind is null or metric in ('doors_sold', 'revenue_won')),
  check ((archived_at is null) = (archived_by is null))
);
-- один активный план на сотрудника (или цех), месяц, показатель и вид дверей
create unique index erp_plans_active_idx on public.erp_plans (coalesce(employee_id, '00000000-0000-0000-0000-000000000000'), period_month, metric, coalesce(door_kind, ''))
  where archived_at is null;
create index erp_plans_month_idx on public.erp_plans (period_month, employee_id) where archived_at is null;

create or replace function app.tg_erp_plans_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.scope <> old.scope or new.employee_id is distinct from old.employee_id or new.period_month <> old.period_month
       or new.metric <> old.metric or new.door_kind is distinct from old.door_kind
       or new.created_by <> old.created_by or new.created_at <> old.created_at then
      raise exception 'guard:immutable' using errcode = 'P0001';
    end if;
    if old.archived_at is not null then
      raise exception 'guard:immutable' using errcode = 'P0001';
    end if;
  end if;
  if new.employee_id is not null then
    -- тот же замок, что при закрытии месяца: план не меняется, пока считается расчётный лист
    perform pg_advisory_xact_lock(hashtext('erp_payslip'), hashtext(new.employee_id::text));
    if app.erp_month_closed(new.employee_id, new.period_month) then
      raise exception 'guard:payroll_closed' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;

-- ── Авансы: реестр, только добавление (ошибка — сторно отдельной строкой) ──
create table public.erp_advances (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.profiles (id) on delete restrict,
  paid_on date not null,
  amount numeric(14, 2) not null check (amount <> 0),
  currency char(3) not null default 'KZT' check (currency = 'KZT'),
  comment text check (char_length(comment) <= 300),
  reverses_advance_id uuid unique references public.erp_advances (id),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  check ((amount < 0) = (reverses_advance_id is not null)),
  check (reverses_advance_id is null or comment is not null)
);
create index erp_advances_employee_idx on public.erp_advances (employee_id, paid_on);

create trigger erp_advances_append_only before update or delete on public.erp_advances for each row execute function app.tg_append_only();
create trigger erp_advances_no_truncate before truncate on public.erp_advances for each statement execute function app.tg_append_only();

-- ── Расчётные листы: снимок расчёта при закрытии месяца; только добавление и аннулирование ──
create table public.erp_payslips (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.profiles (id) on delete restrict,
  period_month date not null check (period_month = date_trunc('month', period_month)::date),
  base_salary numeric(14, 2) not null check (base_salary >= 0),
  commission_percent numeric(5, 2) not null check (commission_percent between 0 and 100),
  commission_basis text not null check (commission_basis in ('payments', 'revenue_won')),
  commission_base_amount numeric(14, 2) not null,
  commission numeric(14, 2) not null check (commission >= 0),
  kpi_bonus numeric(14, 2) not null check (kpi_bonus >= 0),
  -- долг по авансам на конец месяца до вычета; вычитается только из оклада, остаток переходит на следующий месяц
  advances_outstanding numeric(14, 2) not null,
  advance_deducted numeric(14, 2) not null check (advance_deducted >= 0 and advance_deducted <= base_salary),
  total numeric(14, 2) not null,
  currency char(3) not null default 'KZT' check (currency = 'KZT'),
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object' and pg_column_size(detail) < 65536),
  closed_by uuid not null references public.profiles (id),
  closed_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  void_reason text check (char_length(void_reason) between 3 and 500),
  check (advance_deducted <= greatest(advances_outstanding, 0)),
  check (total = base_salary - advance_deducted + commission + kpi_bonus),
  check ((voided_at is null) = (voided_by is null) and (voided_at is null) = (void_reason is null))
);
create unique index erp_payslips_open_idx on public.erp_payslips (employee_id, period_month) where voided_at is null;
create index erp_payslips_month_idx on public.erp_payslips (period_month) where voided_at is null;

-- расчётный лист не правится: можно только аннулировать, и только последний закрытый месяц сотрудника
create or replace function app.tg_erp_payslips_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('erp_payslip'), hashtext(old.employee_id::text));
  if old.voided_at is not null then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  if to_jsonb(new) - 'voided_at' - 'voided_by' - 'void_reason' <> to_jsonb(old) - 'voided_at' - 'voided_by' - 'void_reason' then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  if new.voided_at is not null and exists (
    select 1 from public.erp_payslips s
    where s.employee_id = old.employee_id and s.period_month > old.period_month and s.voided_at is null
  ) then
    raise exception 'guard:payslip_not_last' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger erp_payslips_guard before update on public.erp_payslips for each row execute function app.tg_erp_payslips_guard();
create trigger erp_payslips_no_delete before delete on public.erp_payslips for each row execute function app.tg_no_delete();
create trigger erp_payslips_audit after insert or update on public.erp_payslips for each row execute function app.tg_audit();

-- Закрытый месяц (есть неаннулированный расчётный лист) менять нельзя: бонус уже выплачен по этим планам.
create or replace function app.erp_month_closed(p_employee uuid, p_month date) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.erp_payslips s where s.employee_id = p_employee and s.period_month = p_month and s.voided_at is null)
$$;

-- планы: триггеры (после payslips — guard ссылается на них)
create trigger erp_plans_guard before insert or update on public.erp_plans for each row execute function app.tg_erp_plans_guard();
create trigger erp_plans_touch before update on public.erp_plans for each row execute function app.tg_touch_updated_at();
create trigger erp_plans_version before update on public.erp_plans for each row execute function app.tg_bump_version();
create trigger erp_plans_no_delete before delete on public.erp_plans for each row execute function app.tg_no_delete();
create trigger erp_plans_audit after insert or update on public.erp_plans for each row execute function app.tg_audit();

-- аванс: дата не в будущем; сторно — той же суммы, того же сотрудника, не сторно сторно, и только пока аванс не удержан
create or replace function app.tg_erp_advances_validate() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_orig record;
begin
  if new.paid_on > app.biz_today() then
    raise exception 'guard:payment_in_future' using errcode = 'P0001';
  end if;
  if new.paid_on < date '2015-01-01' then
    raise exception 'guard:payment_too_old' using errcode = 'P0001';
  end if;
  if new.reverses_advance_id is not null then
    perform pg_advisory_xact_lock(hashtext('erp_payslip'), hashtext(new.employee_id::text));
    select a.employee_id, a.amount, a.paid_on into v_orig from public.erp_advances a where a.id = new.reverses_advance_id;
    if not found or v_orig.employee_id <> new.employee_id or v_orig.amount < 0 or new.amount <> -v_orig.amount then
      raise exception 'guard:invalid_reversal' using errcode = 'P0001';
    end if;
    if exists (
      select 1 from public.erp_payslips s
      where s.employee_id = new.employee_id and s.voided_at is null
        and (s.period_month + interval '1 month')::date > v_orig.paid_on
    ) then
      raise exception 'guard:advance_deducted' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;
create trigger erp_advances_validate before insert on public.erp_advances for each row execute function app.tg_erp_advances_validate();
create trigger erp_advances_audit after insert on public.erp_advances for each row execute function app.tg_audit();

-- ── Расходы ──
create table public.erp_expense_categories (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z][a-z_]{1,39}$'),
  name text not null check (char_length(name) between 1 and 80),
  place text check (place in ('office', 'workshop')),
  kind text not null check (kind in ('rent', 'utilities', 'other')),
  sort int not null default 100,
  version int not null default 1,
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
insert into public.erp_expense_categories (code, name, place, kind, sort) values
  ('rent_office', 'Аренда офиса', 'office', 'rent', 10),
  ('rent_workshop', 'Аренда цеха', 'workshop', 'rent', 20),
  ('utilities_office', 'Коммунальные услуги (офис)', 'office', 'utilities', 30),
  ('utilities_workshop', 'Коммунальные услуги (цех)', 'workshop', 'utilities', 40),
  ('other', 'Прочие расходы', null, 'other', 100);
create trigger erp_expense_categories_touch before update on public.erp_expense_categories for each row execute function app.tg_touch_updated_at();
create trigger erp_expense_categories_version before update on public.erp_expense_categories for each row execute function app.tg_bump_version();
create trigger erp_expense_categories_no_delete before delete on public.erp_expense_categories for each row execute function app.tg_no_delete();
create trigger erp_expense_categories_audit after insert or update on public.erp_expense_categories for each row execute function app.tg_audit();

create table public.erp_expenses (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.erp_expense_categories (id) on delete restrict,
  spent_on date not null,
  amount numeric(14, 2) not null check (amount > 0),
  currency char(3) not null default 'KZT' check (currency = 'KZT'),
  comment text check (char_length(comment) <= 500),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  void_reason text check (char_length(void_reason) between 3 and 500),
  check ((voided_at is null) = (voided_by is null) and (voided_at is null) = (void_reason is null))
);
create index erp_expenses_date_idx on public.erp_expenses (spent_on) where voided_at is null;

create or replace function app.tg_erp_expenses_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.spent_on > app.biz_today() + 31 or new.spent_on < date '2015-01-01' then
    raise exception 'guard:expense_date' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' then
    if old.voided_at is not null or new.created_by <> old.created_by or new.created_at <> old.created_at or new.currency <> old.currency then
      raise exception 'guard:immutable' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;
create trigger erp_expenses_guard before insert or update on public.erp_expenses for each row execute function app.tg_erp_expenses_guard();
create trigger erp_expenses_touch before update on public.erp_expenses for each row execute function app.tg_touch_updated_at();
create trigger erp_expenses_version before update on public.erp_expenses for each row execute function app.tg_bump_version();
create trigger erp_expenses_no_delete before delete on public.erp_expenses for each row execute function app.tg_no_delete();
create trigger erp_expenses_audit after insert or update on public.erp_expenses for each row execute function app.tg_audit();

-- ── Цех: станки, детали с ресурсом, журнал обслуживания ──
create table public.erp_machines (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  note text check (char_length(note) <= 1000),
  sort int not null default 100,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  archived_at timestamptz,
  archived_by uuid references public.profiles (id),
  check ((archived_at is null) = (archived_by is null))
);
create trigger erp_machines_touch before update on public.erp_machines for each row execute function app.tg_touch_updated_at();
create trigger erp_machines_version before update on public.erp_machines for each row execute function app.tg_bump_version();
create trigger erp_machines_no_delete before delete on public.erp_machines for each row execute function app.tg_no_delete();
create trigger erp_machines_audit after insert or update on public.erp_machines for each row execute function app.tg_audit();

-- Деталь: ресурс в дверях (изготовленных с даты установки) или в днях (с даты установки).
create table public.erp_machine_parts (
  id uuid primary key default gen_random_uuid(),
  machine_id uuid not null references public.erp_machines (id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  note text check (char_length(note) <= 500),
  resource_kind text not null check (resource_kind in ('doors', 'days')),
  resource_total int not null check (resource_total between 1 and 1000000),
  installed_on date not null,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  archived_at timestamptz,
  archived_by uuid references public.profiles (id),
  check ((archived_at is null) = (archived_by is null))
);
create index erp_machine_parts_machine_idx on public.erp_machine_parts (machine_id) where archived_at is null;

create or replace function app.tg_erp_machine_parts_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.installed_on > app.biz_today() or new.installed_on < date '2000-01-01' then
    raise exception 'guard:part_date' using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' and (old.archived_at is not null or new.machine_id <> old.machine_id or new.created_by <> old.created_by or new.created_at <> old.created_at) then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger erp_machine_parts_guard before insert or update on public.erp_machine_parts for each row execute function app.tg_erp_machine_parts_guard();
create trigger erp_machine_parts_touch before update on public.erp_machine_parts for each row execute function app.tg_touch_updated_at();
create trigger erp_machine_parts_version before update on public.erp_machine_parts for each row execute function app.tg_bump_version();
create trigger erp_machine_parts_no_delete before delete on public.erp_machine_parts for each row execute function app.tg_no_delete();
create trigger erp_machine_parts_audit after insert or update on public.erp_machine_parts for each row execute function app.tg_audit();

create table public.erp_machine_events (
  id bigint generated always as identity primary key,
  machine_id uuid not null references public.erp_machines (id) on delete restrict,
  part_id uuid references public.erp_machine_parts (id) on delete restrict,
  kind text not null check (kind in ('installed', 'serviced', 'replaced', 'note')),
  occurred_on date not null,
  note text check (char_length(note) <= 1000),
  actor_id uuid references public.profiles (id),
  created_at timestamptz not null default now()
);
create index erp_machine_events_machine_idx on public.erp_machine_events (machine_id, occurred_on desc);
create trigger erp_machine_events_append_only before update or delete on public.erp_machine_events for each row execute function app.tg_append_only();

-- ── Права и RLS ──
-- Писать может только сервер (service_role) и только нужные операции; DELETE/TRUNCATE не выдаём никому.
do $$
declare
  t text;
begin
  foreach t in array array['erp_compensation', 'erp_plans', 'erp_advances', 'erp_payslips', 'erp_expense_categories', 'erp_expenses',
                           'erp_machines', 'erp_machine_parts', 'erp_machine_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end
$$;
grant select, insert, update on public.erp_compensation, public.erp_plans, public.erp_payslips, public.erp_expense_categories, public.erp_expenses,
  public.erp_machines, public.erp_machine_parts to service_role;
grant select, insert on public.erp_advances, public.erp_machine_events to service_role;
grant usage on sequence public.erp_machine_events_id_seq to service_role;

-- Руководитель с MFA: всё. Сотрудник: только свои оклад, планы, авансы и расчётные листы (чужие зарплаты не видны никому).
create policy erp_compensation_select on public.erp_compensation for select to authenticated
  using ((select app.effective_role()) = 'admin' or ((select app.effective_role()) = 'manager' and employee_id = (select auth.uid())));
create policy erp_advances_select on public.erp_advances for select to authenticated
  using ((select app.effective_role()) = 'admin' or ((select app.effective_role()) = 'manager' and employee_id = (select auth.uid())));
create policy erp_payslips_select on public.erp_payslips for select to authenticated
  using ((select app.effective_role()) = 'admin' or ((select app.effective_role()) = 'manager' and employee_id = (select auth.uid())));
-- планы: свои — сотруднику; план цеха — всем сотрудникам цеха и руководителю
create policy erp_plans_select on public.erp_plans for select to authenticated
  using (
    (select app.effective_role()) = 'admin'
    or ((select app.effective_role()) = 'manager' and (employee_id = (select auth.uid()) or (scope = 'workshop' and (select app.sees_all_deals()))))
  );
-- расходы — только руководитель
create policy erp_expense_categories_select on public.erp_expense_categories for select to authenticated using ((select app.effective_role()) = 'admin');
create policy erp_expenses_select on public.erp_expenses for select to authenticated using ((select app.effective_role()) = 'admin');
-- станки — руководитель и цех
create policy erp_machines_select on public.erp_machines for select to authenticated
  using ((select app.effective_role()) = 'admin' or ((select app.effective_role()) = 'manager' and (select app.sees_all_deals())));
create policy erp_machine_parts_select on public.erp_machine_parts for select to authenticated
  using ((select app.effective_role()) = 'admin' or ((select app.effective_role()) = 'manager' and (select app.sees_all_deals())));
create policy erp_machine_events_select on public.erp_machine_events for select to authenticated
  using ((select app.effective_role()) = 'admin' or ((select app.effective_role()) = 'manager' and (select app.sees_all_deals())));

-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- Расчёты. Функции rpt_erp_* — только чтение, SECURITY INVOKER: считают от имени сотрудника, RLS действует
-- (менеджер получает только свои цифры). Сервер при закрытии месяца вызывает их же от service_role.
-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════

-- Двери сделки: по выполненному замеру (точнее всего), иначе по пожеланиям клиента, иначе «кол-во дверей» в шапке.
-- Внутри rpt_erp_* нет вызовов app.*: они выполняются от имени сотрудника (SECURITY INVOKER), а схема app ему не выдана.
-- by_kind — сколько дверей каждого покрытия (дверь с двумя покрытиями считается в обоих).
create or replace function public.rpt_erp_deal_doors(p_deal uuid, p_fallback int)
returns table (total int, by_kind jsonb)
language sql stable set search_path = '' as $$
  with m as (
    select m.doors from public.measurements m
    where m.deal_id = p_deal and m.status = 'done' and jsonb_array_length(m.doors) > 0
    order by m.done_at desc nulls last limit 1
  ),
  w as (
    select w.qty, w.spec from public.deal_door_wishes w where w.deal_id = p_deal and w.deleted_at is null
  ),
  src as (
    select case when exists (select 1 from m) then 'm' when exists (select 1 from w) then 'w' else 'd' end as s
  ),
  doors as (
    select 1 as qty, d -> 'coatings' as coatings from m, jsonb_array_elements(m.doors) d where (select s from src) = 'm'
    union all
    select w.qty, w.spec -> 'coatings' from w where (select s from src) = 'w'
  )
  select
    case when (select s from src) = 'd' then coalesce(p_fallback, 0) else coalesce((select sum(qty) from doors), 0) end::int,
    coalesce((
      select jsonb_object_agg(x.k, x.c)
      from (
        select k, sum(doors.qty) as c
        from doors, unnest(array['veneer', 'pvc', 'primer', 'paint', 'mirror', 'bamboo']) k
        where coalesce(doors.coatings, '[]'::jsonb) ? k
        group by k
      ) x
    ), '{}'::jsonb)
$$;

-- Изготовленные двери: сделки, попавшие на этап «изготовлено» (settings.erp_workshop_done_stage) в период, по «кол-ву дверей».
create or replace function public.rpt_erp_doors_produced(p_from date, p_to date)
returns int
language sql stable set search_path = '' as $$
  -- сделка считается один раз — по первому попаданию на этап (вернулась и снова прошла этап — не двойной счёт)
  select coalesce(sum(coalesce(d.doors_count, 0)), 0)::int
  from public.deals d
  join lateral (
    select min(h.changed_at) as first_at
    from public.deal_stage_history h
    join public.pipeline_stages s on s.id = h.to_stage_id
    where h.deal_id = d.id and s.code = (select st.erp_workshop_done_stage from public.settings st where st.id)
  ) f on true
  where d.archived_at is null
    and f.first_at >= (p_from::timestamp at time zone 'Asia/Almaty')
    and f.first_at < ((p_to + 1)::timestamp at time zone 'Asia/Almaty')
$$;

-- Значение показателя сотрудника за период (p_employee игнорируется для doors_produced).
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

-- Достигнутая ступень плана: порог, награда, бонус (percent — от суммы успешных сделок сотрудника за месяц).
create or replace function public.rpt_erp_tier_bonus(p_tiers jsonb, p_percent numeric, p_revenue numeric)
returns jsonb
language sql stable set search_path = '' as $$
  select coalesce((
    select jsonb_build_object(
      'threshold_percent', (t ->> 'threshold_percent')::numeric,
      'reward_kind', t ->> 'reward_kind',
      'reward_value', (t ->> 'reward_value')::numeric,
      'bonus', case when t ->> 'reward_kind' = 'fixed' then (t ->> 'reward_value')::numeric
                    else round(greatest(p_revenue, 0) * (t ->> 'reward_value')::numeric / 100, 2) end
    )
    from jsonb_array_elements(p_tiers) t
    where (t ->> 'threshold_percent')::numeric <= p_percent
    order by (t ->> 'threshold_percent')::numeric desc
    limit 1
  ), jsonb_build_object('bonus', 0))
$$;

-- Планы сотрудника за месяц с прогрессом и бонусом за каждую ступень («сколько получу, если закрою»).
create or replace function public.rpt_erp_plan_progress(p_employee uuid, p_month date)
returns jsonb
language sql stable set search_path = '' as $$
  with bounds as (select p_month as f, (p_month + interval '1 month' - interval '1 day')::date as t),
  rev as (select public.rpt_erp_metric('revenue_won', null, p_employee, b.f, b.t) as v from bounds b),
  pl as (
    select p.id, p.metric, p.door_kind, p.target, p.title, p.tiers, p.version,
      public.rpt_erp_metric(p.metric, p.door_kind, p_employee, b.f, b.t) as achieved
    from public.erp_plans p, bounds b
    where p.employee_id = p_employee and p.period_month = p_month and p.archived_at is null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', pl.id, 'metric', pl.metric, 'door_kind', pl.door_kind, 'target', pl.target, 'title', pl.title, 'version', pl.version,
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
  ) order by pl.metric, pl.door_kind), '[]'::jsonb)
  from pl
$$;

-- Расчёт зарплаты сотрудника за месяц (живой): оклад, процент, бонус по планам, авансы (вычет только из оклада).
create or replace function public.rpt_erp_payslip_calc(p_employee uuid, p_month date)
returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_to date := (p_month + interval '1 month' - interval '1 day')::date;
  c record;
  v_plans jsonb;
  v_base numeric := 0;
  v_pct numeric := 0;
  v_basis text := 'payments';
  v_base_amount numeric := 0;
  v_commission numeric := 0;
  v_bonus numeric := 0;
  v_outstanding numeric := 0;
  v_deducted numeric := 0;
  v_has boolean := false;
begin
  if p_month is null or p_month <> date_trunc('month', p_month)::date then
    raise exception 'invalid' using errcode = '22023';
  end if;
  select k.base_salary, k.commission_percent, k.commission_basis into c
  from public.erp_compensation k where k.employee_id = p_employee and k.effective_from <= v_to
  order by k.effective_from desc limit 1;
  v_has := found; -- FOUND перезапишут следующие SELECT INTO
  if v_has then
    v_base := c.base_salary; v_pct := c.commission_percent; v_basis := c.commission_basis;
  end if;
  v_base_amount := round(public.rpt_erp_metric(v_basis, null, p_employee, p_month, v_to), 2);
  v_commission := round(greatest(v_base_amount, 0) * v_pct / 100, 2);
  v_plans := public.rpt_erp_plan_progress(p_employee, p_month);
  select round(coalesce(sum((x -> 'reached' ->> 'bonus')::numeric), 0), 2) into v_bonus from jsonb_array_elements(v_plans) x;
  -- долг по авансам: всё выданное до конца месяца минус удержанное в закрытых предыдущих месяцах
  select coalesce((select sum(a.amount) from public.erp_advances a where a.employee_id = p_employee and a.paid_on <= v_to), 0)
       - coalesce((select sum(s.advance_deducted) from public.erp_payslips s where s.employee_id = p_employee and s.voided_at is null and s.period_month < p_month), 0)
  into v_outstanding;
  v_outstanding := round(v_outstanding, 2);
  v_deducted := greatest(0, least(v_outstanding, v_base));
  return jsonb_build_object(
    'employee_id', p_employee,
    'period_month', p_month,
    'has_compensation', v_has,
    'base_salary', v_base,
    'commission_percent', v_pct,
    'commission_basis', v_basis,
    'commission_base_amount', v_base_amount,
    'commission', v_commission,
    'kpi_bonus', v_bonus,
    'advances_outstanding', v_outstanding,
    'advance_deducted', v_deducted,
    'advance_carry', v_outstanding - v_deducted,
    'total', v_base - v_deducted + v_commission + v_bonus,
    -- начислено (до удержания аванса) — это и есть стоимость труда для финансов
    'gross', v_base + v_commission + v_bonus,
    'plans', v_plans
  );
end
$$;

-- «Мой план»: планы и расчёт текущего сотрудника за месяц.
create or replace function public.rpt_erp_my_plan(p_month date)
returns jsonb
language sql stable set search_path = '' as $$
  select public.rpt_erp_payslip_calc((select auth.uid()), p_month) || jsonb_build_object('payslip', (
    select jsonb_build_object('id', s.id, 'base_salary', s.base_salary, 'commission', s.commission, 'kpi_bonus', s.kpi_bonus,
      'commission_percent', s.commission_percent, 'commission_basis', s.commission_basis, 'commission_base_amount', s.commission_base_amount,
      'advances_outstanding', s.advances_outstanding, 'advance_deducted', s.advance_deducted, 'total', s.total, 'closed_at', s.closed_at,
      'plans', coalesce(s.detail -> 'plans', '[]'::jsonb))
    from public.erp_payslips s where s.employee_id = (select auth.uid()) and s.period_month = p_month and s.voided_at is null
  ))
$$;

-- KPI команды за месяц (руководитель): по каждому сотруднику отдела продаж — планы с прогрессом.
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
    and (p.active or exists (select 1 from public.erp_plans x where x.employee_id = p.id and x.period_month = p_month and x.archived_at is null)));
end
$$;

-- Зарплата за месяц (руководитель): расчёт по каждому сотруднику + закрытый лист, если есть.
create or replace function public.rpt_erp_payroll(p_month date)
returns jsonb
language plpgsql stable set search_path = '' as $$
begin
  if (select app.effective_role()) is distinct from 'admin' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id, 'name', p.full_name, 'active', p.active, 'role', p.role, 'team', p.team,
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
    and (p.active or exists (select 1 from public.erp_payslips s where s.employee_id = p.id and s.period_month = p_month and s.voided_at is null)));
end
$$;

-- Финансы за период (руководитель): выручка, поступления, расходы по статьям, зарплата, по менеджерам, по месяцам.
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
    'payments', (select coalesce(sum(pm.amount), 0) from public.deal_payments pm where pm.paid_on between p_from and p_to),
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
          (select coalesce(sum(pm.amount), 0) from public.deal_payments pm join public.deals d on d.id = pm.deal_id where d.owner_id = p.id and pm.paid_on between p_from and p_to) as pay
        from public.profiles p
        where p.role in ('admin', 'manager') and p.team = 'sales'
      ) x
      where x.rev > 0 or x.won > 0 or x.pay > 0
    ),
    'months', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'month', to_char(m.m, 'YYYY-MM-DD'),
        'revenue_won', (select coalesce(sum(d.amount), 0) from public.deals d where d.status = 'won' and d.archived_at is null
                        and d.closed_at >= greatest(m.m::date, p_from)::timestamp at time zone 'Asia/Almaty'
                        and d.closed_at < (least((m.m + interval '1 month')::date, p_to + 1))::timestamp at time zone 'Asia/Almaty'),
        'payments', (select coalesce(sum(pm.amount), 0) from public.deal_payments pm
                     where pm.paid_on >= greatest(m.m::date, p_from) and pm.paid_on < least((m.m + interval '1 month')::date, p_to + 1)),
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

-- Цех за месяц: изготовлено дверей, план цеха, станки с деталями и остатком ресурса.
create or replace function public.rpt_erp_workshop(p_month date)
returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Almaty')::date;
  v_to date := (p_month + interval '1 month' - interval '1 day')::date;
  v_from_ts timestamptz := p_month::timestamp at time zone 'Asia/Almaty';
  v_to_ts timestamptz := (v_to + 1)::timestamp at time zone 'Asia/Almaty';
  v_plan record;
  v_produced int;
begin
  if p_month is null or p_month <> date_trunc('month', p_month)::date then
    raise exception 'invalid' using errcode = '22023';
  end if;
  v_produced := public.rpt_erp_doors_produced(p_month, v_to);
  select p.id, p.target, p.title, p.tiers, p.version into v_plan
  from public.erp_plans p where p.scope = 'workshop' and p.period_month = p_month and p.archived_at is null limit 1;
  return jsonb_build_object(
    'month', p_month,
    'done_stage', (select st.erp_workshop_done_stage from public.settings st where st.id),
    'produced', v_produced,
    -- запущено в производство: попали на этап «production» (заказ получен → цех) в этом месяце
    'launched', (
      select coalesce(sum(coalesce(d.doors_count, 0)), 0)::int from public.deals d
      where d.archived_at is null and exists (
        select 1 from public.deal_stage_history h join public.pipeline_stages s on s.id = h.to_stage_id
        where h.deal_id = d.id and s.code = 'production' and h.changed_at >= v_from_ts and h.changed_at < v_to_ts)
    ),
    'in_production', (
      select coalesce(sum(coalesce(d.doors_count, 0)), 0)::int from public.deals d
      join public.pipeline_stages s on s.id = d.stage_id
      join public.pipelines pl on pl.id = d.pipeline_id
      where d.status = 'open' and d.archived_at is null and (pl.code = 'workshop' or s.code = 'production')
    ),
    'plan', case when v_plan.id is null then null else jsonb_build_object(
      'id', v_plan.id, 'target', v_plan.target, 'title', v_plan.title, 'version', v_plan.version,
      'percent', round(v_produced * 100 / v_plan.target, 1)) end,
    'machines', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', m.id, 'name', m.name, 'note', m.note, 'version', m.version,
        'parts', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'id', pt.id, 'name', pt.name, 'note', pt.note, 'resource_kind', pt.resource_kind, 'resource_total', pt.resource_total,
            'installed_on', pt.installed_on, 'version', pt.version,
            'used', case when pt.resource_kind = 'doors' then public.rpt_erp_doors_produced(pt.installed_on, v_today) else v_today - pt.installed_on end,
            'due_on', case when pt.resource_kind = 'days' then pt.installed_on + pt.resource_total end
          ) order by pt.created_at), '[]'::jsonb)
          from public.erp_machine_parts pt where pt.machine_id = m.id and pt.archived_at is null
        ),
        'events', (
          select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'part_id', e.part_id, 'kind', e.kind, 'occurred_on', e.occurred_on, 'note', e.note, 'actor', pr.full_name)
                                    order by e.occurred_on desc, e.id desc), '[]'::jsonb)
          from (select * from public.erp_machine_events e where e.machine_id = m.id order by e.occurred_on desc, e.id desc limit 10) e
          left join public.profiles pr on pr.id = e.actor_id
        )
      ) order by m.sort, m.name), '[]'::jsonb)
      from public.erp_machines m where m.archived_at is null
    )
  );
end
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.rpt_erp_deal_doors(uuid, int)',
    'public.rpt_erp_doors_produced(date, date)',
    'public.rpt_erp_metric(text, text, uuid, date, date)',
    'public.rpt_erp_tier_bonus(jsonb, numeric, numeric)',
    'public.rpt_erp_plan_progress(uuid, date)',
    'public.rpt_erp_payslip_calc(uuid, date)',
    'public.rpt_erp_my_plan(date)',
    'public.rpt_erp_kpi(date)',
    'public.rpt_erp_payroll(date)',
    'public.rpt_erp_finance(date, date)',
    'public.rpt_erp_workshop(date)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end
$$;

-- ── Закрытие месяца: снимок расчёта одним действием (сервер, после проверки прав) ──
create or replace function public.svc_erp_close_payslip(p_actor uuid, p_employee uuid, p_month date) returns uuid
language plpgsql set search_path = '' as $$
declare
  c jsonb;
  v_id uuid;
begin
  perform set_config('app.actor_id', p_actor::text, true);
  perform set_config('app.actor_kind', 'user', true);
  -- один расчёт за раз на сотрудника: без двойного закрытия при двух нажатиях
  perform pg_advisory_xact_lock(hashtext('erp_payslip'), hashtext(p_employee::text));
  if not exists (select 1 from public.profiles p where p.id = p_employee and p.role in ('admin', 'manager')) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  -- закрывается только закончившийся месяц: иначе оплаты и сделки до конца месяца ни в один лист не попали бы
  if p_month >= date_trunc('month', app.biz_today())::date then
    raise exception 'guard:payroll_future' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.erp_payslips s where s.employee_id = p_employee and s.period_month = p_month and s.voided_at is null) then
    raise exception 'guard:payroll_closed' using errcode = 'P0001';
  end if;
  -- месяцы закрываются по порядку: иначе удержанные авансы посчитались бы дважды или потерялись
  if exists (select 1 from public.erp_payslips s where s.employee_id = p_employee and s.period_month > p_month and s.voided_at is null) then
    raise exception 'guard:payroll_later_closed' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.erp_payslips s where s.employee_id = p_employee and s.period_month < p_month and s.voided_at is null)
     and not exists (select 1 from public.erp_payslips s where s.employee_id = p_employee and s.period_month = (p_month - interval '1 month')::date and s.voided_at is null) then
    raise exception 'guard:payroll_order' using errcode = 'P0001';
  end if;
  c := public.rpt_erp_payslip_calc(p_employee, p_month);
  if not (c ->> 'has_compensation')::boolean then
    raise exception 'guard:no_compensation' using errcode = 'P0001';
  end if;
  insert into public.erp_payslips (employee_id, period_month, base_salary, commission_percent, commission_basis, commission_base_amount, commission,
    kpi_bonus, advances_outstanding, advance_deducted, total, detail, closed_by)
  values (p_employee, p_month, (c ->> 'base_salary')::numeric, (c ->> 'commission_percent')::numeric, c ->> 'commission_basis',
    (c ->> 'commission_base_amount')::numeric, (c ->> 'commission')::numeric, (c ->> 'kpi_bonus')::numeric,
    (c ->> 'advances_outstanding')::numeric, (c ->> 'advance_deducted')::numeric, (c ->> 'total')::numeric,
    jsonb_build_object('plans', c -> 'plans'), p_actor)
  returning id into v_id;
  return v_id;
end
$$;

-- Обслуживание детали: ресурс считается заново с указанной даты; при замене можно задать новый ресурс. Событие — в журнал станка.
create or replace function public.svc_erp_part_service(p_actor uuid, p_part uuid, p_version int, p_kind text, p_occurred_on date, p_note text, p_new_total int)
returns void
language plpgsql set search_path = '' as $$
declare
  v_machine uuid;
begin
  perform set_config('app.actor_id', p_actor::text, true);
  perform set_config('app.actor_kind', 'user', true);
  if p_kind not in ('serviced', 'replaced') then
    raise exception 'invalid' using errcode = '22023';
  end if;
  update public.erp_machine_parts
  set installed_on = p_occurred_on, resource_total = coalesce(p_new_total, resource_total)
  where id = p_part and version = p_version and archived_at is null
  returning machine_id into v_machine;
  if v_machine is null then
    if exists (select 1 from public.erp_machine_parts where id = p_part and archived_at is null) then
      raise exception 'version_conflict' using errcode = 'P0001';
    end if;
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  insert into public.erp_machine_events (machine_id, part_id, kind, occurred_on, note, actor_id)
  values (v_machine, p_part, p_kind, p_occurred_on, p_note, p_actor);
end
$$;

revoke all on function public.svc_erp_close_payslip(uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.svc_erp_close_payslip(uuid, uuid, date) to service_role;
revoke all on function public.svc_erp_part_service(uuid, uuid, int, text, date, text, int) from public, anon, authenticated;
grant execute on function public.svc_erp_part_service(uuid, uuid, int, text, date, text, int) to service_role;
