-- Замер — документ-наряд: визит замерщика и шапка бумажного бланка.
-- Шапка заполняется из сделки при назначении, правится до выполнения и замораживается после.
-- Логика назначения/выполнения и напоминания — этап «Замеры и напоминания».

create table public.measurements (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals (id) on delete restrict,
  status public.measurement_status not null default 'pending',
  due_on date, -- срок по правилу «N дней после предоплаты» (снимок); null — замер без предоплаты
  trigger_payment_id uuid unique references public.deal_payments (id),
  measurer_id uuid references public.profiles (id),
  scheduled_start timestamptz,
  duration_min int not null default 60 check (duration_min between 15 and 480),
  schedule_version int not null default 0,
  scheduled_by uuid references public.profiles (id),
  instructions text check (char_length(instructions) <= 1000),
  lat numeric(9, 6) check (lat between -90 and 90),
  lng numeric(9, 6) check (lng between -180 and 180),
  form_version smallint not null default 1,
  -- шапка бланка: Номер CRM, Дата, Имя, Телефон, Адрес, Кол-во дверей, Срок изготовления, Установка
  deal_number bigint,
  customer_name text check (char_length(customer_name) <= 120),
  customer_phone text check (customer_phone ~ '^\+[1-9][0-9]{7,14}$'),
  city text check (char_length(city) <= 80),
  address text check (char_length(address) <= 500),
  form_date date,
  doors_count int check (doors_count between 1 and 500),
  production_term_days int check (production_term_days between 1 and 365),
  installation_required boolean,
  measurer_notes text check (char_length(measurer_notes) <= 2000),
  late_reason text check (late_reason is null or char_length(late_reason) between 5 and 500),
  is_late_scheduled boolean not null default false,
  completed_late boolean,
  done_at timestamptz,
  done_by uuid references public.profiles (id),
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles (id),
  cancel_reason text check (char_length(cancel_reason) <= 500),
  created_by uuid references public.profiles (id),
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status not in ('scheduled', 'done') or (
    measurer_id is not null and scheduled_start is not null and deal_number is not null
    and customer_name is not null and customer_phone is not null)),
  check (status <> 'done' or (
    done_at is not null and form_date is not null and address is not null and doors_count is not null
    and production_term_days is not null and installation_required is not null)),
  check (status <> 'cancelled' or (cancelled_at is not null and cancel_reason is not null))
);

create unique index measurements_one_active on public.measurements (deal_id) where status in ('pending', 'scheduled');
create index measurements_status_due_idx on public.measurements (status, due_on);
create index measurements_measurer_idx on public.measurements (measurer_id, scheduled_start) where status = 'scheduled';

-- Переходы статусов и заморозка выполненного/отменённого документа.
create or replace function app.tg_measurements_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if old.status in ('done', 'cancelled') then
      raise exception 'measurement_locked' using errcode = 'P0001';
    end if;
    if not (
      (old.status = 'pending' and new.status in ('pending', 'scheduled', 'cancelled', 'done'))
      or (old.status = 'scheduled' and new.status in ('scheduled', 'done', 'cancelled'))
    ) then
      raise exception 'guard:invalid_transition' using errcode = 'P0001';
    end if;
    if new.deal_id <> old.deal_id then
      raise exception 'guard:invalid_transition' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;

create trigger measurements_guard before update on public.measurements
  for each row execute function app.tg_measurements_guard();
create trigger measurements_touch before update on public.measurements
  for each row execute function app.tg_touch_updated_at();
create trigger measurements_version before update on public.measurements
  for each row execute function app.tg_bump_version();
create trigger measurements_no_delete before delete on public.measurements
  for each row execute function app.tg_no_delete();
create trigger measurements_audit after insert or update on public.measurements
  for each row execute function app.tg_audit();
