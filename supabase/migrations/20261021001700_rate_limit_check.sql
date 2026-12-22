-- Проверка лимита БЕЗ увеличения счётчика: для схемы «считаем только неудачные попытки»
-- (вход, код подтверждения). Иначе успешные входы офиса за одним IP блокировали бы всех сотрудников.

create or replace function public.svc_rate_limit_check(p_key text, p_max int, p_window_s int) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((
    select r.count
    from app.rate_limits r
    where r.key = p_key
      and r.window_start = to_timestamp(floor(extract(epoch from now()) / p_window_s) * p_window_s)
  ), 0) < p_max
$$;

revoke all on function public.svc_rate_limit_check(text, int, int) from public, anon, authenticated;
grant execute on function public.svc_rate_limit_check(text, int, int) to service_role;
