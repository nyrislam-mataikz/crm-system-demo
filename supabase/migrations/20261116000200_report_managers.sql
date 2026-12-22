-- «Сделки по менеджерам» в «Сводном отчёте» не менялись при выборе периода (16.11): блок показывал только открытые
-- сейчас сделки. Теперь — за период: сколько новых сделок у каждого ответственного, сколько успешных (и на какую
-- сумму) и отказов. Одним проходом по сделкам; как остальные отчёты — STABLE и SECURITY INVOKER (действует RLS).
-- Ответственный — текущий (сделку передали — она считается у нового). p_owner: null — все, иначе — один сотрудник.

create or replace function public.rpt_managers(p_from timestamptz, p_to timestamptz, p_owner uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_result jsonb;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.owner_id, 'name', x.full_name, 'new', x.new_cnt, 'won', x.won_cnt, 'won_sum', x.won_sum, 'lost', x.lost_cnt, 'open', x.open_cnt)
    order by x.new_cnt desc, x.won_cnt desc, x.full_name nulls last), '[]'::jsonb)
  into v_result
  from (
    select d.owner_id, p.full_name,
      count(*) filter (where d.created_at >= p_from and d.created_at < p_to) as new_cnt,
      count(*) filter (where d.status = 'won' and d.closed_at >= p_from and d.closed_at < p_to) as won_cnt,
      coalesce(sum(d.amount) filter (where d.status = 'won' and d.closed_at >= p_from and d.closed_at < p_to), 0) as won_sum,
      count(*) filter (where d.status = 'lost' and d.closed_at >= p_from and d.closed_at < p_to) as lost_cnt,
      count(*) filter (where d.status = 'open') as open_cnt
    from public.deals d
    left join public.profiles p on p.id = d.owner_id
    where d.archived_at is null and (p_owner is null or d.owner_id = p_owner)
    group by d.owner_id, p.full_name
  ) x
  where x.new_cnt > 0 or x.won_cnt > 0 or x.lost_cnt > 0;
  return v_result;
end
$$;
revoke all on function public.rpt_managers(timestamptz, timestamptz, uuid) from public, anon;
grant execute on function public.rpt_managers(timestamptz, timestamptz, uuid) to authenticated, service_role;
