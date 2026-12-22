-- «Анализ продаж» то открывался, то нет (16.11): отчёт воронки упирался в лимит времени запроса (8 с). Для каждой
-- сделки периода он заново перебирал всю историю этапов: на рабочей базе (7 тыс. сделок, 14 тыс. записей истории)
-- 10 с за месяц и почти 2 минуты за год. Теперь самый дальний этап считается одним проходом; результат тот же.

create or replace function public.rpt_funnel(p_from timestamptz, p_to timestamptz, p_owner uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_pipeline uuid;
  v_cohort int;
  v_result jsonb;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  select p.id into v_pipeline from public.pipelines p where p.is_default and p.archived_at is null;

  select count(*) into v_cohort
  from public.deals d
  where d.pipeline_id = v_pipeline and d.archived_at is null and d.created_at >= p_from and d.created_at < p_to
    and (p_owner is null or d.owner_id = p_owner);

  with stages as (
    select s.id, s.name, s.color_key, s.sort, s.kind, s.code
    from public.pipeline_stages s
    where s.pipeline_id = v_pipeline and s.archived_at is null
  ),
  scoped as (
    select d.id, d.amount, d.status, d.stage_id, d.created_at
    from public.deals d
    where d.pipeline_id = v_pipeline and d.archived_at is null and (p_owner is null or d.owner_id = p_owner)
  ),
  hist as (
    select h.deal_id, h.from_stage_id, h.to_stage_id, h.changed_at,
           lead(h.changed_at) over (partition by h.deal_id order by h.changed_at, h.id) as left_at
    from public.deal_stage_history h
    join scoped d on d.id = h.deal_id
  ),
  now_in as (
    select d.stage_id, count(*) as cnt, coalesce(sum(d.amount), 0) as total from scoped d where d.status = 'open' group by 1
  ),
  entered as (
    select h.to_stage_id as stage_id, count(distinct h.deal_id) as cnt, coalesce(sum(d.amount), 0) as total
    from (select distinct h.deal_id, h.to_stage_id from hist h where h.changed_at >= p_from and h.changed_at < p_to) h
    join scoped d on d.id = h.deal_id
    group by 1
  ),
  lost_at as (
    -- этап, с которого сделку перевели в «Отказ»
    select h.from_stage_id as stage_id, count(distinct h.deal_id) as cnt, coalesce(sum(d.amount), 0) as total
    from hist h
    join stages ls on ls.id = h.to_stage_id and ls.kind = 'lost'
    join scoped d on d.id = h.deal_id
    where h.changed_at >= p_from and h.changed_at < p_to and h.from_stage_id is not null
    group by 1
  ),
  -- самый дальний этап (не «Отказ») по истории каждой сделки периода — одним проходом с группировкой
  -- (раньше — подзапрос по всей истории на каждую сделку: 10 с за месяц, почти 2 минуты за год)
  reached_hist as (
    select h.deal_id, max(s.sort) as max_sort
    from public.deal_stage_history h
    join stages s on s.id = h.to_stage_id and s.kind <> 'lost'
    where h.deal_id in (select d.id from scoped d where d.created_at >= p_from and d.created_at < p_to)
    group by h.deal_id
  ),
  reached as (
    -- как далеко по воронке дошла каждая сделка периода (отказ — не «дальше»). Первый этап прошла любая сделка;
    -- у перенесённых из amoCRM истории может не быть — тогда считаем по текущему этапу.
    select d.id as deal_id,
      greatest(
        (select min(s.sort) from stages s where s.kind <> 'lost'),
        coalesce(rh.max_sort, 0),
        coalesce(cs.sort, 0)
      ) as max_sort
    from scoped d
    left join reached_hist rh on rh.deal_id = d.id
    left join stages cs on cs.id = d.stage_id and cs.kind <> 'lost'
    where d.created_at >= p_from and d.created_at < p_to
  ),
  durations as (
    select h.to_stage_id as stage_id, avg(extract(epoch from (h.left_at - h.changed_at)) / 86400.0) as avg_days
    from hist h
    where h.left_at is not null and h.left_at >= p_from and h.left_at < p_to
    group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'name', s.name, 'color', s.color_key, 'kind', s.kind, 'code', s.code,
      'now', coalesce(n.cnt, 0), 'now_sum', coalesce(n.total, 0),
      'entered', coalesce(e.cnt, 0), 'entered_sum', coalesce(e.total, 0),
      'lost', coalesce(l.cnt, 0), 'lost_sum', coalesce(l.total, 0),
      'reached', case when s.kind = 'lost' then null else (select count(*) from reached r where r.max_sort >= s.sort) end,
      'avg_days', round(du.avg_days::numeric, 1)
    ) order by s.sort), '[]'::jsonb)
  into v_result
  from stages s
  left join now_in n on n.stage_id = s.id
  left join entered e on e.stage_id = s.id
  left join lost_at l on l.stage_id = s.id
  left join durations du on du.stage_id = s.id;

  return jsonb_build_object('cohort', v_cohort, 'stages', v_result);
end
$$;
