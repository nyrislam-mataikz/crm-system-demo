-- Напоминания в CRM (колокольчик). Генератор — svc_generate_reminders, его раз в 5 минут вызывает крон
-- (/api/cron/reminders). Повторный запуск дублей не даёт: у каждого напоминания свой dedupe_key.
-- Telegram подключится позже поверх этой же таблицы.

create table public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id),
  kind text not null check (kind ~ '^[a-z0-9_]{1,40}$'),
  deal_id uuid references public.deals (id),
  measurement_id uuid references public.measurements (id),
  task_id uuid references public.tasks (id),
  title text not null check (char_length(title) between 1 and 200),
  body text check (char_length(body) <= 1000),
  -- только относительная ссылка внутри CRM
  link text check (link ~ '^/[A-Za-z0-9/_?=&.%-]*$' and char_length(link) <= 300),
  dedupe_key text not null unique check (char_length(dedupe_key) between 1 and 200),
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;

alter table public.notifications enable row level security;
revoke all on public.notifications from public, anon, authenticated, service_role;
grant select on public.notifications to authenticated;
grant select, insert, update on public.notifications to service_role;
create policy notifications_select on public.notifications for select to authenticated
  using (user_id = (select auth.uid()) and (select app.effective_role()) is not null);

-- Отметить прочитанными: свои (p_ids = null — все).
create or replace function public.svc_mark_notifications_read(p_user uuid, p_ids bigint[]) returns int
language plpgsql set search_path = '' as $$
declare
  n int;
begin
  update public.notifications set read_at = now()
  where user_id = p_user and read_at is null and (p_ids is null or id = any (p_ids));
  get diagnostics n = row_count;
  return n;
end
$$;

-- Кому: ответственный сделки, а если его нет — активные руководители.
create or replace function app.deal_recipients(p_owner uuid) returns setof uuid
language sql stable set search_path = '' as $$
  select p.id from public.profiles p where p.id = p_owner and p.active
  union
  select p.id from public.profiles p where p_owner is null and p.role = 'admin' and p.active
$$;

create or replace function public.svc_generate_reminders(p_now timestamptz default now()) returns int
language plpgsql set search_path = '' as $$
declare
  s record;
  v_lt timestamp := p_now at time zone 'Asia/Almaty';
  v_today date := (p_now at time zone 'Asia/Almaty')::date;
  v_workday boolean;
  v_worktime boolean;
  v_total int := 0;
  n int;
begin
  select * into s from public.settings limit 1;
  v_workday := extract(isodow from v_lt)::smallint = any (s.work_days);
  v_worktime := v_workday and v_lt::time between s.work_start and s.work_end;

  -- R1. Предоплата получена — назначьте замер до срока (сразу, в течение суток после появления замера)
  insert into public.notifications (user_id, kind, deal_id, measurement_id, title, body, link, dedupe_key)
  select r.uid, 'measurement_assign', d.id, m.id,
         format('Сделка №%s: назначьте замер', d.number),
         case when m.due_on is not null then format('Предоплата получена. Замер — до %s включительно.', to_char(m.due_on, 'DD.MM')) end,
         format('/deals/%s', d.number), format('r1:%s:%s', m.id, r.uid)
  from public.measurements m
  join public.deals d on d.id = m.deal_id
  cross join lateral app.deal_recipients(d.owner_id) r(uid)
  where m.status = 'pending' and m.created_at > p_now - interval '1 day' and m.created_at <= p_now
  on conflict (dedupe_key) do nothing;
  get diagnostics n = row_count; v_total := v_total + n;

  -- R2. Замер ждёт назначения больше 2 часов (в рабочее время)
  if v_worktime then
    insert into public.notifications (user_id, kind, deal_id, measurement_id, title, body, link, dedupe_key)
    select r.uid, 'measurement_assign', d.id, m.id,
           format('Сделка №%s: замер всё ещё не назначен', d.number),
           case when m.due_on is not null then format('Срок — до %s.', to_char(m.due_on, 'DD.MM')) end,
           format('/deals/%s', d.number), format('r2:%s:%s', m.id, r.uid)
    from public.measurements m
    join public.deals d on d.id = m.deal_id
    cross join lateral app.deal_recipients(d.owner_id) r(uid)
    where m.status = 'pending' and m.created_at <= p_now - interval '2 hours' and (m.due_on is null or m.due_on >= v_today)
    on conflict (dedupe_key) do nothing;
    get diagnostics n = row_count; v_total := v_total + n;
  end if;

  -- R3. Завтра последний день, а замер не назначен — ответственному и руководителям (с 10:00)
  if v_lt::time >= time '10:00' then
    insert into public.notifications (user_id, kind, deal_id, measurement_id, title, body, link, dedupe_key)
    select u.uid, 'measurement_due', d.id, m.id,
           format('Сделка №%s: завтра последний день для замера', d.number),
           'Замерщик ещё не назначен.', format('/deals/%s', d.number), format('r3:%s:%s', m.id, u.uid)
    from public.measurements m
    join public.deals d on d.id = m.deal_id
    cross join lateral (
      select r.uid from app.deal_recipients(d.owner_id) r(uid)
      union select p.id from public.profiles p where p.role = 'admin' and p.active
    ) u
    where m.status = 'pending' and m.due_on = v_today + 1
    on conflict (dedupe_key) do nothing;
    get diagnostics n = row_count; v_total := v_total + n;

    -- R4. Срок замера прошёл — каждый день в 10:00, пока не назначат
    insert into public.notifications (user_id, kind, deal_id, measurement_id, title, body, link, dedupe_key)
    select r.uid, 'measurement_overdue', d.id, m.id,
           format('Сделка №%s: замер просрочен', d.number),
           format('Срок был до %s. Назначьте замерщика.', to_char(m.due_on, 'DD.MM')),
           format('/deals/%s', d.number), format('r4:%s:%s:%s', m.id, r.uid, v_today)
    from public.measurements m
    join public.deals d on d.id = m.deal_id
    cross join lateral app.deal_recipients(d.owner_id) r(uid)
    where m.status = 'pending' and m.due_on < v_today
    on conflict (dedupe_key) do nothing;
    get diagnostics n = row_count; v_total := v_total + n;
  end if;

  -- R5. Замерщику: назначен/перенесён (каждое назначение — своё), на завтра (с 19:00), на сегодня (с 08:00), отменён
  insert into public.notifications (user_id, kind, measurement_id, title, body, link, dedupe_key)
  select m.measurer_id, 'visit_scheduled', m.id,
         format('Замер %s', to_char(m.scheduled_start at time zone 'Asia/Almaty', 'DD.MM HH24:MI')),
         concat_ws(', ', m.city, m.address), format('/m/%s', m.id), format('r5s:%s:%s', m.id, m.schedule_version)
  from public.measurements m
  join public.profiles p on p.id = m.measurer_id and p.active
  where m.status = 'scheduled' and m.scheduled_start > p_now
  on conflict (dedupe_key) do nothing;
  get diagnostics n = row_count; v_total := v_total + n;

  insert into public.notifications (user_id, kind, measurement_id, title, body, link, dedupe_key)
  select m.measurer_id, 'visit_soon', m.id,
         case when (m.scheduled_start at time zone 'Asia/Almaty')::date = v_today
              then format('Сегодня замер в %s', to_char(m.scheduled_start at time zone 'Asia/Almaty', 'HH24:MI'))
              else format('Завтра замер в %s', to_char(m.scheduled_start at time zone 'Asia/Almaty', 'HH24:MI')) end,
         concat_ws(', ', m.city, m.address), format('/m/%s', m.id),
         format('r5d:%s:%s', m.id, (m.scheduled_start at time zone 'Asia/Almaty')::date)
           || case when (m.scheduled_start at time zone 'Asia/Almaty')::date = v_today then ':today' else ':eve' end
  from public.measurements m
  join public.profiles p on p.id = m.measurer_id and p.active
  where m.status = 'scheduled' and m.scheduled_start > p_now
    and (((m.scheduled_start at time zone 'Asia/Almaty')::date = v_today and v_lt::time >= time '08:00')
      or ((m.scheduled_start at time zone 'Asia/Almaty')::date = v_today + 1 and v_lt::time >= time '19:00'))
  on conflict (dedupe_key) do nothing;
  get diagnostics n = row_count; v_total := v_total + n;

  insert into public.notifications (user_id, kind, measurement_id, title, body, link, dedupe_key)
  select m.measurer_id, 'visit_cancelled', m.id, 'Замер отменён',
         concat_ws(' — ', concat_ws(', ', m.city, m.address), m.cancel_reason), '/m', format('r5c:%s', m.id)
  from public.measurements m
  join public.profiles p on p.id = m.measurer_id and p.active
  where m.status = 'cancelled' and m.cancelled_at > p_now - interval '1 day'
  on conflict (dedupe_key) do nothing;
  get diagnostics n = row_count; v_total := v_total + n;

  -- R6. Визит прошёл 3 часа назад, а «Замер выполнен» не отмечен — замерщику; на следующий день с 09:30 — ответственному
  insert into public.notifications (user_id, kind, measurement_id, title, body, link, dedupe_key)
  select m.measurer_id, 'visit_not_marked', m.id, 'Отметьте «Замер выполнен»',
         format('Замер %s — %s', to_char(m.scheduled_start at time zone 'Asia/Almaty', 'DD.MM HH24:MI'), concat_ws(', ', m.city, m.address)),
         format('/m/%s', m.id), format('r6m:%s:%s', m.id, m.schedule_version)
  from public.measurements m
  join public.profiles p on p.id = m.measurer_id and p.active
  where m.status = 'scheduled' and m.scheduled_start + make_interval(mins => m.duration_min) + interval '3 hours' < p_now
  on conflict (dedupe_key) do nothing;
  get diagnostics n = row_count; v_total := v_total + n;

  if v_lt::time >= time '09:30' then
    insert into public.notifications (user_id, kind, deal_id, measurement_id, title, body, link, dedupe_key)
    select r.uid, 'visit_not_marked', d.id, m.id,
           format('Сделка №%s: замер не отмечен', d.number),
           format('Визит был %s, замерщик не отметил «Замер выполнен».', to_char(m.scheduled_start at time zone 'Asia/Almaty', 'DD.MM HH24:MI')),
           format('/deals/%s', d.number), format('r6o:%s:%s:%s', m.id, m.schedule_version, r.uid)
    from public.measurements m
    join public.deals d on d.id = m.deal_id
    cross join lateral app.deal_recipients(d.owner_id) r(uid)
    where m.status = 'scheduled' and (m.scheduled_start at time zone 'Asia/Almaty')::date < v_today
    on conflict (dedupe_key) do nothing;
    get diagnostics n = row_count; v_total := v_total + n;
  end if;

  -- M. Замер выполнен — ответственному
  insert into public.notifications (user_id, kind, deal_id, measurement_id, title, body, link, dedupe_key)
  select r.uid, 'measurement_done', d.id, m.id,
         format('Сделка №%s: замер выполнен', d.number),
         format('%s %s в бланке.', m.doors_count,
                case when m.doors_count % 10 = 1 and m.doors_count % 100 <> 11 then 'дверь'
                     when m.doors_count % 10 between 2 and 4 and m.doors_count % 100 not between 12 and 14 then 'двери'
                     else 'дверей' end),
         format('/measurements/%s', m.id), format('m:%s:%s', m.id, r.uid)
  from public.measurements m
  join public.deals d on d.id = m.deal_id
  cross join lateral app.deal_recipients(d.owner_id) r(uid)
  where m.status = 'done' and m.done_at > p_now - interval '1 day' and r.uid is distinct from m.done_by
  on conflict (dedupe_key) do nothing;
  get diagnostics n = row_count; v_total := v_total + n;

  -- R7. Задача через 15 минут и просроченная (перенос срока — новое напоминание)
  insert into public.notifications (user_id, kind, deal_id, task_id, title, body, link, dedupe_key)
  select t.assignee_id, case when t.due_at <= p_now then 'task_overdue' else 'task_soon' end, t.deal_id, t.id,
         case when t.due_at <= p_now then format('Просрочена задача: %s', left(t.title, 150))
              else format('Через 15 минут: %s', left(t.title, 150)) end,
         case when d.number is not null then format('Сделка №%s', d.number) end,
         coalesce(format('/deals/%s', d.number), '/tasks'),
         format('r7:%s:%s:%s', t.id, extract(epoch from t.due_at)::bigint, case when t.due_at <= p_now then 'over' else 'soon' end)
  from public.tasks t
  join public.profiles p on p.id = t.assignee_id and p.active
  left join public.deals d on d.id = t.deal_id
  where t.status = 'open' and t.due_at <= p_now + interval '15 minutes' and t.due_at > p_now - interval '7 days'
  on conflict (dedupe_key) do nothing;
  get diagnostics n = row_count; v_total := v_total + n;

  return v_total;
end
$$;

do $$
declare
  f text;
begin
  foreach f in array array['public.svc_mark_notifications_read(uuid, bigint[])', 'public.svc_generate_reminders(timestamptz)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$$;
revoke all on function app.deal_recipients(uuid) from public;
