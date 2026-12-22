-- Лимиты частоты без Redis: окно фиксированной длины. Ключи — HMAC (сырые IP/email не храним).

create table app.rate_limits (
  key text not null check (char_length(key) between 1 and 120),
  window_start timestamptz not null,
  count int not null default 0,
  primary key (key, window_start)
);

create index rate_limits_window_idx on app.rate_limits (window_start);

-- true — можно, false — лимит исчерпан.
create or replace function public.svc_rate_limit_hit(p_key text, p_max int, p_window_s int) returns boolean
language plpgsql set search_path = '' as $$
declare
  v_window timestamptz;
  v_count int;
begin
  if p_max < 1 or p_window_s < 1 or p_window_s > 86400 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  v_window := to_timestamp(floor(extract(epoch from now()) / p_window_s) * p_window_s);
  insert into app.rate_limits as r (key, window_start, count)
  values (p_key, v_window, 1)
  on conflict (key, window_start) do update set count = r.count + 1
  returning r.count into v_count;
  return v_count <= p_max;
end
$$;

revoke all on function public.svc_rate_limit_hit(text, int, int) from public, anon, authenticated;
grant execute on function public.svc_rate_limit_hit(text, int, int) to service_role;
