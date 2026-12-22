-- Отчёты для «Рабочего стола» и «Аналитики». Только чтение: STABLE (база не даст в них ничего изменить) и SECURITY INVOKER —
-- считаются от имени сотрудника, поэтому RLS действует как при обычном чтении (замерщик и руководитель без MFA получают нули).
-- p_owner: null — по всем сотрудникам («Все»), иначе — сделки, задачи и звонки этого сотрудника («Мои»).
-- Период — [p_from, p_to): границы дней по Алматы считает сервер.

create or replace function public.rpt_desktop(p_from timestamptz, p_to timestamptz, p_owner uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Almaty')::date;
  v_from_date date := (p_from at time zone 'Asia/Almaty')::date;
  v_to_date date := ((p_to - interval '1 microsecond') at time zone 'Asia/Almaty')::date;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'tasks', (
      select jsonb_build_object(
        'overdue', count(*) filter (where t.status = 'open' and t.due_at < now()),
        'overdue_in_period', count(*) filter (where t.status = 'open' and t.due_at < now() and t.due_at >= p_from and t.due_at < p_to),
        'open', count(*) filter (where t.status = 'open' and t.due_at >= now()),
        'created_in_period', count(*) filter (where t.created_at >= p_from and t.created_at < p_to),
        'done_in_period', count(*) filter (where t.status = 'done' and t.completed_at >= p_from and t.completed_at < p_to)
      )
      from public.tasks t
      where p_owner is null or t.assignee_id = p_owner
    ),
    'deals', (
      select jsonb_build_object(
        'open', count(*) filter (where d.status = 'open'),
        'open_sum', coalesce(sum(d.amount) filter (where d.status = 'open'), 0),
        'unassigned', count(*) filter (where d.status = 'open' and d.owner_id is null),
        'new', count(*) filter (where d.created_at >= p_from and d.created_at < p_to),
        'new_sum', coalesce(sum(d.amount) filter (where d.created_at >= p_from and d.created_at < p_to), 0),
        'won', count(*) filter (where d.status = 'won' and d.closed_at >= p_from and d.closed_at < p_to),
        'won_sum', coalesce(sum(d.amount) filter (where d.status = 'won' and d.closed_at >= p_from and d.closed_at < p_to), 0),
        'lost', count(*) filter (where d.status = 'lost' and d.closed_at >= p_from and d.closed_at < p_to),
        'without_tasks', count(*) filter (where d.status = 'open' and not exists (
          select 1 from public.tasks t where t.deal_id = d.id and t.status = 'open')),
        'without_tasks_sum', coalesce(sum(d.amount) filter (where d.status = 'open' and not exists (
          select 1 from public.tasks t where t.deal_id = d.id and t.status = 'open')), 0)
      )
      from public.deals d
      where d.archived_at is null and (p_owner is null or d.owner_id = p_owner)
    ),
    'sources', (
      select coalesce(jsonb_agg(jsonb_build_object('source', x.source, 'channel', x.channel, 'count', x.cnt, 'sum', x.total) order by x.cnt desc, x.source), '[]'::jsonb)
      from (
        select d.source_channel::text as source, ch.label as channel, count(*) as cnt, coalesce(sum(d.amount), 0) as total
        from public.deals d
        left join public.chat_channels ch on ch.id = d.channel_id
        where d.archived_at is null and d.created_at >= p_from and d.created_at < p_to and (p_owner is null or d.owner_id = p_owner)
        group by 1, 2
      ) x
    ),
    'managers', (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.owner_id, 'name', x.full_name, 'open', x.open_cnt, 'open_sum', x.open_sum, 'new', x.new_cnt)
                                order by x.open_cnt desc, x.full_name nulls last), '[]'::jsonb)
      from (
        select d.owner_id, p.full_name,
          count(*) filter (where d.status = 'open') as open_cnt,
          coalesce(sum(d.amount) filter (where d.status = 'open'), 0) as open_sum,
          count(*) filter (where d.created_at >= p_from and d.created_at < p_to) as new_cnt
        from public.deals d
        left join public.profiles p on p.id = d.owner_id
        where d.archived_at is null and (p_owner is null or d.owner_id = p_owner)
        group by d.owner_id, p.full_name
        having count(*) filter (where d.status = 'open') > 0 or count(*) filter (where d.created_at >= p_from and d.created_at < p_to) > 0
      ) x
    ),
    'payments', (
      select jsonb_build_object(
        'net', coalesce(sum(pm.amount), 0),
        'count', count(*) filter (where pm.kind in ('prepayment', 'balance')),
        'prepayments', count(*) filter (where pm.kind = 'prepayment')
      )
      from public.deal_payments pm
      join public.deals d on d.id = pm.deal_id
      where pm.paid_on between v_from_date and v_to_date and (p_owner is null or d.owner_id = p_owner)
    ),
    'measurements', (
      select jsonb_build_object(
        'pending', count(*) filter (where m.status = 'pending'),
        'scheduled', count(*) filter (where m.status = 'scheduled'),
        'overdue', count(*) filter (where m.status in ('pending', 'scheduled') and m.due_on < v_today),
        'done_in_period', count(*) filter (where m.status = 'done' and m.done_at >= p_from and m.done_at < p_to)
      )
      from public.measurements m
      join public.deals d on d.id = m.deal_id
      where p_owner is null or d.owner_id = p_owner
    ),
    'calls', (
      select jsonb_build_object(
        'incoming', count(*) filter (where c.direction = 'in' and c.result = 'answered'),
        'missed', count(*) filter (where c.direction = 'in' and c.result = 'missed'),
        'outgoing', count(*) filter (where c.direction = 'out'),
        'outgoing_answered', count(*) filter (where c.direction = 'out' and c.result = 'answered'),
        'talk_seconds', coalesce(sum(c.talk_seconds) filter (where c.result = 'answered'), 0)
      )
      from public.calls c
      left join public.deals d on d.id = c.deal_id
      where c.started_at >= p_from and c.started_at < p_to
        and (p_owner is null or c.employee_id = p_owner or (c.employee_id is null and d.owner_id = p_owner))
    ),
    'chats', jsonb_build_object(
      'awaiting', (
        select count(*) from public.chat_threads t left join public.deals d on d.id = t.deal_id
        where t.awaiting_reply_since is not null and (p_owner is null or d.owner_id = p_owner)
      ),
      'incoming', (
        select count(*) from public.chat_messages m left join public.deals d on d.id = m.deal_id
        where m.direction = 'in' and m.msg_timestamp >= p_from and m.msg_timestamp < p_to and (p_owner is null or d.owner_id = p_owner)
      ),
      'sent', (
        select count(*) from public.chat_messages m
        where m.origin = 'crm' and m.duplicate_of is null and m.created_at >= p_from and m.created_at < p_to
          and (p_owner is null or m.sender_id = p_owner)
      )
    )
  );
end
$$;

-- Анализ продаж: по этапам основной воронки — сколько сейчас, сколько перешло в этап за период, сколько потеряно
-- на этапе, конверсия сделок периода (дошли до этапа или дальше) и среднее время в этапе.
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
  reached as (
    -- как далеко по воронке дошла каждая сделка периода (отказ — не «дальше»). Первый этап прошла любая сделка;
    -- у перенесённых из amoCRM истории может не быть — тогда считаем по текущему этапу.
    select d.id as deal_id,
      greatest(
        (select min(s.sort) from stages s where s.kind <> 'lost'),
        coalesce((select max(s.sort) from hist h join stages s on s.id = h.to_stage_id and s.kind <> 'lost' where h.deal_id = d.id), 0),
        coalesce((select s.sort from stages s where s.id = d.stage_id and s.kind <> 'lost'), 0)
      ) as max_sort
    from scoped d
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

-- Сводный отчёт: по дням, неделям или месяцам — новые сделки, успешные сделки и их сумма, поступления.
create or replace function public.rpt_series(p_from timestamptz, p_to timestamptz, p_owner uuid, p_bucket text) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_from_date date := (p_from at time zone 'Asia/Almaty')::date;
  v_to_date date := ((p_to - interval '1 microsecond') at time zone 'Asia/Almaty')::date;
  v_result jsonb;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '800 days' or p_bucket not in ('day', 'week', 'month') then
    raise exception 'invalid' using errcode = '22023';
  end if;
  with buckets as (
    select gs::date as bk
    from generate_series(date_trunc(p_bucket, v_from_date::timestamp), date_trunc(p_bucket, v_to_date::timestamp), ('1 ' || p_bucket)::interval) gs
  ),
  scoped as (
    select d.id, d.amount, d.status, d.created_at, d.closed_at
    from public.deals d
    where d.archived_at is null and (p_owner is null or d.owner_id = p_owner)
  ),
  new_b as (
    select date_trunc(p_bucket, d.created_at at time zone 'Asia/Almaty')::date as bk, count(*) as cnt
    from scoped d where d.created_at >= p_from and d.created_at < p_to group by 1
  ),
  won_b as (
    select date_trunc(p_bucket, d.closed_at at time zone 'Asia/Almaty')::date as bk, count(*) as cnt, coalesce(sum(d.amount), 0) as total
    from scoped d where d.status = 'won' and d.closed_at >= p_from and d.closed_at < p_to group by 1
  ),
  lost_b as (
    select date_trunc(p_bucket, d.closed_at at time zone 'Asia/Almaty')::date as bk, count(*) as cnt
    from scoped d where d.status = 'lost' and d.closed_at >= p_from and d.closed_at < p_to group by 1
  ),
  pay_b as (
    select date_trunc(p_bucket, pm.paid_on::timestamp)::date as bk, coalesce(sum(pm.amount), 0) as total
    from public.deal_payments pm join scoped d on d.id = pm.deal_id
    where pm.paid_on between v_from_date and v_to_date group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'bucket', b.bk, 'new', coalesce(n.cnt, 0), 'won', coalesce(w.cnt, 0), 'won_sum', coalesce(w.total, 0),
      'lost', coalesce(l.cnt, 0), 'payments', coalesce(pb.total, 0)
    ) order by b.bk), '[]'::jsonb)
  into v_result
  from buckets b
  left join new_b n on n.bk = b.bk
  left join won_b w on w.bk = b.bk
  left join lost_b l on l.bk = b.bk
  left join pay_b pb on pb.bk = b.bk;
  return v_result;
end
$$;

-- Отчёт по сотрудникам: сделки, задачи, примечания, звонки, сообщения и поступления каждого руководителя и менеджера.
create or replace function public.rpt_employees(p_from timestamptz, p_to timestamptz, p_owner uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_from_date date := (p_from at time zone 'Asia/Almaty')::date;
  v_to_date date := ((p_to - interval '1 microsecond') at time zone 'Asia/Almaty')::date;
  v_result jsonb;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.open_deals desc, x.name), '[]'::jsonb)
  into v_result
  from (
    select p.id, p.full_name as name, p.role, p.active,
      (select count(*) from public.deals d where d.owner_id = p.id and d.status = 'open' and d.archived_at is null) as open_deals,
      (select coalesce(sum(d.amount), 0) from public.deals d where d.owner_id = p.id and d.status = 'open' and d.archived_at is null) as open_sum,
      (select count(*) from public.deals d where d.owner_id = p.id and d.archived_at is null and d.created_at >= p_from and d.created_at < p_to) as new_deals,
      (select count(*) from public.deals d where d.owner_id = p.id and d.status = 'won' and d.closed_at >= p_from and d.closed_at < p_to) as won,
      (select coalesce(sum(d.amount), 0) from public.deals d where d.owner_id = p.id and d.status = 'won' and d.closed_at >= p_from and d.closed_at < p_to) as won_sum,
      (select count(*) from public.deals d where d.owner_id = p.id and d.status = 'lost' and d.closed_at >= p_from and d.closed_at < p_to) as lost,
      (select count(*) from public.notes n where n.author_id = p.id and n.kind = 'note' and n.created_at >= p_from and n.created_at < p_to) as notes,
      (select count(*) from public.tasks t where t.assignee_id = p.id and t.status = 'open') as tasks_open,
      (select count(*) from public.tasks t where t.assignee_id = p.id and t.status = 'open' and t.due_at < now()) as tasks_overdue,
      (select count(*) from public.tasks t where t.assignee_id = p.id and t.status = 'done' and t.completed_at >= p_from and t.completed_at < p_to) as tasks_done,
      (select count(*) from public.calls c where c.employee_id = p.id and c.direction = 'in' and c.result = 'answered' and c.started_at >= p_from and c.started_at < p_to) as calls_in,
      (select count(*) from public.calls c where c.employee_id = p.id and c.direction = 'out' and c.started_at >= p_from and c.started_at < p_to) as calls_out,
      (select coalesce(sum(c.talk_seconds), 0) from public.calls c where c.employee_id = p.id and c.result = 'answered' and c.started_at >= p_from and c.started_at < p_to) as talk_seconds,
      (select count(*) from public.chat_messages m where m.sender_id = p.id and m.origin = 'crm' and m.duplicate_of is null and m.created_at >= p_from and m.created_at < p_to) as messages,
      (select coalesce(sum(pm.amount), 0) from public.deal_payments pm join public.deals d on d.id = pm.deal_id
         where d.owner_id = p.id and pm.paid_on between v_from_date and v_to_date) as payments
    from public.profiles p
    where p.role in ('admin', 'manager') and (p_owner is null or p.id = p_owner)
  ) x
  where x.active or x.open_deals > 0 or x.new_deals > 0 or x.won > 0 or x.calls_in > 0 or x.calls_out > 0 or x.messages > 0;
  return v_result;
end
$$;

-- Звонки по сотрудникам: входящие (с ответом), исходящие, пропущенные, время разговоров.
-- Пропущенный входящий никому не принадлежит — строка без сотрудника (в «Мои» — пропущенные по своим сделкам).
create or replace function public.rpt_calls(p_from timestamptz, p_to timestamptz, p_owner uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_result jsonb;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.employee_id, 'name', x.full_name, 'ext', x.ext,
      'in', x.in_cnt, 'out', x.out_cnt, 'out_answered', x.out_ok, 'missed', x.missed,
      'talk_in', x.talk_in, 'talk_out', x.talk_out
    ) order by (x.in_cnt + x.out_cnt) desc, x.full_name nulls last), '[]'::jsonb)
  into v_result
  from (
    select c.employee_id, p.full_name, max(c.employee_ext) as ext,
      count(*) filter (where c.direction = 'in' and c.result = 'answered') as in_cnt,
      count(*) filter (where c.direction = 'out') as out_cnt,
      count(*) filter (where c.direction = 'out' and c.result = 'answered') as out_ok,
      count(*) filter (where c.direction = 'in' and c.result = 'missed') as missed,
      coalesce(sum(c.talk_seconds) filter (where c.direction = 'in' and c.result = 'answered'), 0) as talk_in,
      coalesce(sum(c.talk_seconds) filter (where c.direction = 'out' and c.result = 'answered'), 0) as talk_out
    from public.calls c
    left join public.profiles p on p.id = c.employee_id
    left join public.deals d on d.id = c.deal_id
    where c.started_at >= p_from and c.started_at < p_to and c.status = 'ended'
      and (p_owner is null or c.employee_id = p_owner or (c.employee_id is null and d.owner_id = p_owner))
    group by c.employee_id, p.full_name
  ) x;
  return v_result;
end
$$;

-- Отчёты читают от имени сотрудника (RLS); выполнять их может и сервер.
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.rpt_desktop(timestamptz, timestamptz, uuid)',
    'public.rpt_funnel(timestamptz, timestamptz, uuid)',
    'public.rpt_series(timestamptz, timestamptz, uuid, text)',
    'public.rpt_employees(timestamptz, timestamptz, uuid)',
    'public.rpt_calls(timestamptz, timestamptz, uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end
$$;
