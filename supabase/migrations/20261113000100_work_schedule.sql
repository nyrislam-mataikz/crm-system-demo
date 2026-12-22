-- График смен (решение заказчика 13.11): кнопка «Начать смену» работала плохо — ночные заявки доставались тому, кто нажал
-- первым. Теперь менеджер заранее отмечает в календаре дни, когда работает (добавить или убрать день можно когда угодно,
-- прошедшие дни не меняются). Часы дня — по умолчанию рабочие часы компании из «Настроек» (9:00–18:00); на конкретный
-- день их можно поменять (пришёл позже, ушёл раньше). Руководитель правит график любого сотрудника.
-- «На смене» = сегодня в графике и сейчас внутри часов этого дня. Новые заявки по кругу раздаются только тем, кто
-- на смене; пришедшие вне смен (ночь, выходной) ждут в очереди и раздаются по кругу, как только начнётся чья-то смена.

-- рабочий день компании — до 18:00 (было 19:00 по умолчанию); руководитель может поменять в «Настройках»
update public.settings set work_end = time '18:00' where work_end = time '19:00';

create table public.work_schedule (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete restrict,
  day date not null,
  starts_at time not null,
  ends_at time not null,
  -- день убрали из графика (строка остаётся — история, кто и когда убрал, видна в журнале)
  removed_at timestamptz,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (profile_id, day),
  check (ends_at > starts_at)
);
comment on table public.work_schedule is 'График смен: день и часы, когда сотрудник на смене. Новые заявки по кругу — только тем, кто на смене.';
create index work_schedule_day_idx on public.work_schedule (day, profile_id) where removed_at is null;

create trigger work_schedule_touch before update on public.work_schedule
  for each row execute function app.tg_touch_updated_at();
create trigger work_schedule_no_delete before delete on public.work_schedule
  for each row execute function app.tg_no_delete();
-- кто и когда менял график (в том числе убрал день) — в «Журнале действий»
create trigger work_schedule_audit after insert or update on public.work_schedule
  for each row execute function app.tg_audit();

alter table public.work_schedule enable row level security;
revoke all on public.work_schedule from public, anon, authenticated, service_role;
grant select on public.work_schedule to authenticated;
grant select, insert, update on public.work_schedule to service_role;
-- график команды видят руководитель и менеджеры (чтобы договориться о сменах), остальные — только свой
create policy work_schedule_select on public.work_schedule for select to authenticated
  using (profile_id = (select auth.uid()) or (select app.effective_role()) in ('admin', 'manager'));

-- переход: кто сегодня уже нажал «Начать смену» — в графике на сегодня с этого времени до конца рабочего дня
-- (чтобы в день обновления заявки шли как шли; дальше менеджеры заполняют график сами)
insert into public.work_schedule (profile_id, day, starts_at, ends_at)
select s.profile_id, (now() at time zone 'Asia/Almaty')::date,
       date_trunc('minute', s.started_at at time zone 'Asia/Almaty')::time, st.work_end
from public.work_shifts s
cross join public.settings st
where s.ended_at is null
  and (s.started_at at time zone 'Asia/Almaty')::date = (now() at time zone 'Asia/Almaty')::date
  and date_trunc('minute', s.started_at at time zone 'Asia/Almaty')::time < st.work_end
on conflict (profile_id, day) do nothing;

-- ── «На смене» — по графику ──
drop function public.svc_set_shift(uuid, uuid, boolean);
drop function app.on_shift(uuid);

create function app.on_shift(p_profile uuid, p_at timestamptz default now()) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.work_schedule w
    where w.profile_id = p_profile
      and w.removed_at is null
      and w.day = (p_at at time zone 'Asia/Almaty')::date
      and (p_at at time zone 'Asia/Almaty')::time >= w.starts_at
      and (p_at at time zone 'Asia/Almaty')::time < w.ends_at
  )
$$;
revoke all on function app.on_shift(uuid, timestamptz) from public;
grant execute on function app.on_shift(uuid, timestamptz) to service_role;

comment on table public.work_shifts is 'Не используется с 13.11 (кнопка «Начать смену» заменена графиком work_schedule); хранится как история.';

-- ── Изменить график: себе — менеджер и руководитель; любому — руководитель ──
-- p_days — список дней [{"day":"2026-11-16","start":"09:00","end":"18:00"}]; без start — день убрать из графика.
create or replace function public.svc_set_schedule(p_actor uuid, p_profile uuid, p_days jsonb) returns int
language plpgsql set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Almaty')::date;
  v_role text;
  v_item jsonb;
  v_day date;
  v_start time;
  v_end time;
  v_n int := 0;
begin
  perform app.set_actor(p_actor);
  select p.role::text into v_role from public.profiles p where p.id = p_actor and p.active;
  if v_role is null or v_role not in ('admin', 'manager') or (p_actor <> p_profile and v_role <> 'admin') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_profile and p.active and p.role in ('admin', 'manager')) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_days) is distinct from 'array' or jsonb_array_length(p_days) between 1 and 62 is not true then
    raise exception 'invalid' using errcode = '22023';
  end if;

  for v_item in select e from jsonb_array_elements(p_days) e loop
    v_day := (v_item ->> 'day')::date;
    -- прошедшие дни — история (по ним уже раздавали заявки); вперёд — на полгода
    if v_day is null or v_day < v_today or v_day > v_today + 186 then
      raise exception 'guard:schedule_day' using errcode = 'P0001';
    end if;
    if v_item ->> 'start' is null then
      update public.work_schedule set removed_at = now() where profile_id = p_profile and day = v_day and removed_at is null;
    else
      v_start := (v_item ->> 'start')::time;
      v_end := (v_item ->> 'end')::time;
      if v_end is null or v_end <= v_start then
        raise exception 'guard:schedule_hours' using errcode = 'P0001';
      end if;
      insert into public.work_schedule as w (profile_id, day, starts_at, ends_at, created_by)
      values (p_profile, v_day, v_start, v_end, p_actor)
      on conflict (profile_id, day) do update set starts_at = excluded.starts_at, ends_at = excluded.ends_at, removed_at = null
      where (w.starts_at, w.ends_at, w.removed_at) is distinct from (excluded.starts_at, excluded.ends_at, null::timestamptz);
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end
$$;
revoke all on function public.svc_set_schedule(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.svc_set_schedule(uuid, uuid, jsonb) to service_role;

-- ── Очередь: раздать, как только кто-то на смене ──
-- Раньше ждали 10 минут после первой нажатой «Начать смену», чтобы подключились остальные. Теперь начало смен известно
-- заранее: в 9:00 на смене все, кто в графике с 9:00, — ночные заявки делятся между ними по кругу (крон раз в 5 минут).
create or replace function public.svc_distribute_lead_queue() returns integer
language plpgsql set search_path = '' as $$
declare
  v_q record;
  v_owner uuid;
  v_call record;
  v_task uuid;
  v_n integer := 0;
begin
  -- раздаёт система (уведомление ответственному — «Новая заявка»)
  perform set_config('app.actor_id', '', true);
  perform pg_advisory_xact_lock(hashtextextended('lead_queue', 0));

  -- что уже не ждёт (взяли вручную, закрыли, в архиве) — из очереди
  delete from app.lead_queue q
  using public.deals d
  where d.id = q.deal_id and (d.owner_id is not null or d.status <> 'open' or d.archived_at is not null);

  if not exists (
    select 1 from public.profiles p
    where p.active and p.auto_assign and p.role in ('admin', 'manager') and p.team = 'sales' and app.on_shift(p.id)
  ) then
    return 0;
  end if;

  for v_q in
    select q.deal_id from app.lead_queue q
    where not exists (select 1 from public.calls c where c.deal_id = q.deal_id and c.status = 'active')
    order by q.queued_at, q.deal_id
  loop
    v_owner := app.next_lead_owner();
    exit when v_owner is null;
    update public.deals set owner_id = v_owner
    where id = v_q.deal_id and owner_id is null and status = 'open' and archived_at is null;
    delete from app.lead_queue where deal_id = v_q.deal_id;
    v_n := v_n + 1;

    select c.id, c.contact_id into v_call from public.calls c
    where c.deal_id = v_q.deal_id and c.direction = 'in' and c.result = 'missed' and c.followup_task_id is null
    order by c.started_at desc limit 1;
    if v_call.id is not null and not exists (
      select 1 from public.tasks t where t.deal_id = v_q.deal_id and t.kind = 'call' and t.status = 'open' and t.created_by is null
    ) then
      insert into public.tasks (deal_id, contact_id, assignee_id, kind, title, description, due_at)
      values (v_q.deal_id, v_call.contact_id, v_owner, 'call', 'Перезвонить: пропущенный звонок',
              'Клиент звонил и не дозвонился.', now() + interval '15 minutes')
      returning id into v_task;
      update public.calls set followup_task_id = v_task where id = v_call.id;
    end if;
  end loop;
  return v_n;
end
$$;
revoke all on function public.svc_distribute_lead_queue() from public, anon, authenticated;
grant execute on function public.svc_distribute_lead_queue() to service_role;
