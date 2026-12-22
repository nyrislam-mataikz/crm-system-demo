-- Сотрудники, роли, настройки компании, токены привязки Telegram.

create table public.profiles (
  id uuid primary key references auth.users (id) on delete restrict,
  full_name text not null check (char_length(full_name) between 1 and 120),
  -- копия почты для списка команды (читает только руководитель через сервер; колонка не выдана authenticated)
  email text not null unique check (email = lower(email) and char_length(email) between 3 and 254),
  role public.user_role not null,
  phone_e164 text check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  active boolean not null default true,
  -- временный пароль от руководителя → при входе обязательная смена
  must_change_password boolean not null default false,
  telegram_chat_id bigint unique,
  telegram_username text check (telegram_username ~ '^[A-Za-z0-9_]{1,64}$'),
  telegram_linked_at timestamptz,
  amo_user_id bigint unique,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger profiles_touch before update on public.profiles
  for each row execute function app.tg_touch_updated_at();
create trigger profiles_version before update on public.profiles
  for each row execute function app.tg_bump_version();
create trigger profiles_no_delete before delete on public.profiles
  for each row execute function app.tg_no_delete();

-- Нельзя понизить или отключить последнего активного руководителя.
create or replace function app.tg_profiles_last_admin() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.role = 'admin' and old.active and (new.role <> 'admin' or not new.active) then
    -- сериализуем такие изменения, чтобы два руководителя не понизили друг друга одновременно
    perform pg_advisory_xact_lock(hashtext('profiles_last_admin'));
    if not exists (
      select 1 from public.profiles p
      where p.role = 'admin' and p.active and p.id <> old.id
    ) then
      raise exception 'guard:last_admin' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;

create trigger profiles_last_admin before update of role, active on public.profiles
  for each row execute function app.tg_profiles_last_admin();

-- Роль текущего пользователя для политик RLS.
-- Руководитель без второго фактора (aal1) и отключённый сотрудник получают NULL — то есть ничего не видят.
create or replace function app.effective_role() returns public.user_role
language sql stable security definer set search_path = '' as $$
  select case
           when p.role = 'admin' and coalesce((select auth.jwt()) ->> 'aal', 'aal1') <> 'aal2' then null
           else p.role
         end
  from public.profiles p
  where p.id = (select auth.uid()) and p.active
$$;

revoke all on function app.effective_role() from public;
grant execute on function app.effective_role() to authenticated, service_role;

-- Настройки компании: одна строка.
create table public.settings (
  id boolean primary key default true check (id),
  measurement_sla_days smallint not null default 3 check (measurement_sla_days between 1 and 30),
  measurement_sla_mode text not null default 'calendar' check (measurement_sla_mode in ('calendar', 'working')),
  default_prepayment_percent numeric(5, 2) not null default 70 check (default_prepayment_percent between 0 and 100),
  work_days smallint[] not null default '{1,2,3,4,5,6}' check (work_days <@ '{1,2,3,4,5,6,7}'::smallint[]),
  work_start time not null default '09:00',
  work_end time not null default '19:00',
  quiet_start time not null default '21:00',
  quiet_end time not null default '08:00',
  auto_claim_on_reply boolean not null default true,
  tg_measurer_details boolean not null default false,
  min_measurement_photos smallint not null default 1 check (min_measurement_photos between 0 and 20),
  new_lead_tg text not null default 'all_managers' check (new_lead_tg in ('all_managers', 'admins', 'none')),
  version int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id),
  check (work_end > work_start)
);

insert into public.settings (id) values (true);

create trigger settings_touch before update on public.settings
  for each row execute function app.tg_touch_updated_at();
create trigger settings_version before update on public.settings
  for each row execute function app.tg_bump_version();
create trigger settings_no_delete before delete on public.settings
  for each row execute function app.tg_no_delete();

create or replace function app.default_prepayment_percent() returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.default_prepayment_percent from public.settings s where s.id), 70)
$$;
revoke all on function app.default_prepayment_percent() from public;
grant execute on function app.default_prepayment_percent() to service_role;

-- Одноразовые токены привязки Telegram: храним только sha256, срок 10 минут.
create table public.telegram_link_tokens (
  token_hash bytea primary key check (octet_length(token_hash) = 32),
  user_id uuid not null references public.profiles (id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index telegram_link_tokens_user_idx on public.telegram_link_tokens (user_id);
