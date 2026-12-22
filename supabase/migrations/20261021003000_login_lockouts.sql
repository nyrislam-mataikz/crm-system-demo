-- Ступенчатая блокировка входа (вместо окна «15 минут разом»).
-- После каждых N неудач подряд — пауза 1, 3, 5, 15, 30 минут, дальше +30 за каждые следующие N.
-- Успешный вход обнуляет счётчик; сутки без неудач — тоже. Ключи — HMAC (сырых email и IP нет).

create table app.login_lockouts (
  key text primary key check (char_length(key) between 1 and 120),
  failures int not null default 0 check (failures >= 0),
  locked_until timestamptz,
  last_failure_at timestamptz not null default now()
);
create index login_lockouts_last_idx on app.login_lockouts (last_failure_at);
alter table app.login_lockouts enable row level security;
revoke all on app.login_lockouts from public, anon, authenticated;
grant select, insert, update, delete on app.login_lockouts to service_role;

-- То же правило, что lib/domain/lockout.ts (lockMinutes)
create or replace function app.lock_minutes(p_failures int, p_step int) returns int
language sql immutable set search_path = '' as $$
  select case
    when p_failures < p_step or p_failures % p_step <> 0 then 0
    when p_failures / p_step <= 5 then (array[1, 3, 5, 15, 30])[p_failures / p_step]
    else 30 + (p_failures / p_step - 5) * 30
  end
$$;

-- Заблокирован ли ключ: время окончания блокировки или null.
create or replace function public.svc_login_check(p_key text) returns timestamptz
language sql stable set search_path = '' as $$
  select l.locked_until from app.login_lockouts l where l.key = p_key and l.locked_until > now()
$$;

-- Неудачная попытка: +1 к счётчику (сутки без неудач — счёт заново); на каждой N-й — блокировка.
create or replace function public.svc_login_failure(p_key text, p_step int) returns timestamptz
language plpgsql set search_path = '' as $$
declare
  v_failures int;
  v_until timestamptz;
begin
  if p_step < 1 or p_step > 1000 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  insert into app.login_lockouts as l (key, failures, last_failure_at)
  values (p_key, 1, now())
  on conflict (key) do update set
    failures = case when l.last_failure_at < now() - interval '24 hours' then 1 else l.failures + 1 end,
    last_failure_at = now()
  returning failures into v_failures;

  if app.lock_minutes(v_failures, p_step) > 0 then
    v_until := now() + make_interval(mins => app.lock_minutes(v_failures, p_step));
    update app.login_lockouts set locked_until = v_until where key = p_key;
  end if;
  return v_until;
end
$$;

-- Успешный вход: счётчик обнуляется.
create or replace function public.svc_login_success(p_key text) returns void
language sql set search_path = '' as $$
  delete from app.login_lockouts where key = p_key
$$;

-- Уборка: старые окна лимитов и давно «остывшие» счётчики (вызывает крон).
create or replace function public.svc_cleanup_limits() returns int
language plpgsql set search_path = '' as $$
declare
  n int;
  m int;
begin
  delete from app.rate_limits where window_start < now() - interval '2 days';
  get diagnostics n = row_count;
  delete from app.login_lockouts where last_failure_at < now() - interval '2 days' and (locked_until is null or locked_until < now());
  get diagnostics m = row_count;
  return n + m;
end
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.svc_login_check(text)', 'public.svc_login_failure(text, int)', 'public.svc_login_success(text)', 'public.svc_cleanup_limits()'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$$;
revoke all on function app.lock_minutes(int, int) from public;
