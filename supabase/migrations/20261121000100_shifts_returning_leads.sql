-- Смены и раздача заявок (решение заказчика 21.11), повторные клиенты.
--
-- 1) «График» убран (менеджеры его толком не заполняли) — вернулась кнопка «Начать смену».
--    • Начал смену до начала рабочего дня (9:00 в «Настройках», включительно до 9:00:59) — вовремя;
--      позже — опоздал: весь этот день ему достаётся только часть заявок (по умолчанию 50%) от того, что получил бы вовремя.
--    • Ночные заявки (очередь) ждут опоздавших до 9:30 (начало дня + «ждать опоздавших», по умолчанию 30 минут) и
--      раздаются только тем, кто к этому времени на смене. Кто не вышел на смену — заявок из очереди не получает.
--    • Круг считает заявки каждого за сегодня: следующий — у кого меньше всего заявок относительно его доли.
--      Опоздавший получает заявки, пока не наберёт свою половину; вовремя пришедшие — поровну.
--    • В выходной (не рабочий день в «Настройках») опозданий нет и очередь раздаётся сразу.
-- 2) Повторный клиент: написал или позвонил клиент, у которого уже была сделка, а открытой сейчас нет:
--    • последняя сделка закрыта «Отказом» — она возвращается в работу (этап «Новая заявка») к тому же менеджеру;
--    • последняя сделка «Завершена» (купил) — новая сделка «повторный заказ» тому же менеджеру (выручка прошлой не трогается).
--    Если прежний ответственный уволен или не из отдела продаж — заявка идёт по кругу, как новая.
--    Повторное обращение не считается новым лидом и не двигает круг.
-- 3) Журнал полученных лидов (lead_assignments) — для плана лидов в КПИ: кому и как досталась каждая новая заявка.

-- ── Настройки ──
alter table public.settings
  add column shift_grace_minutes smallint not null default 30 check (shift_grace_minutes between 0 and 180),
  add column late_lead_share smallint not null default 50 check (late_lead_share between 10 and 100);
comment on column public.settings.shift_grace_minutes is 'Сколько минут после начала рабочего дня ночная очередь заявок ждёт опоздавших.';
comment on column public.settings.late_lead_share is 'Опоздавшему на смену — такая доля (%) заявок дня от того, что он получил бы вовремя.';

-- ── Смены по дням ──
create table public.shift_days (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete restrict,
  day date not null,
  -- первое «Начать смену» за день: по нему считается опоздание
  started_at timestamptz not null,
  late boolean not null,
  -- снова начал после «Закончить смену» (опоздание не меняется)
  resumed_at timestamptz,
  ended_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (profile_id, day),
  check (ended_at is null or ended_at >= started_at)
);
comment on table public.shift_days is 'Смена сотрудника за день (кнопка «Начать смену»): во сколько начал, опоздал ли, закончил ли. Вместо графика с 21.11.';
create index shift_days_day_idx on public.shift_days (day, profile_id);

create trigger shift_days_touch before update on public.shift_days
  for each row execute function app.tg_touch_updated_at();
create trigger shift_days_no_delete before delete on public.shift_days
  for each row execute function app.tg_no_delete();
create trigger shift_days_audit after insert or update on public.shift_days
  for each row execute function app.tg_audit();

alter table public.shift_days enable row level security;
revoke all on public.shift_days from public, anon, authenticated, service_role;
grant select on public.shift_days to authenticated;
grant select, insert, update on public.shift_days to service_role;
-- кто на смене — видят руководитель и менеджеры, остальные — только свою
create policy shift_days_select on public.shift_days for select to authenticated
  using (profile_id = (select auth.uid()) or (select app.effective_role()) in ('admin', 'manager'));

-- переход: кто в момент обновления на смене по графику — на смене и после него (без опоздания), чтобы заявки шли как
-- шли; дальше менеджеры нажимают «Начать смену» сами
insert into public.shift_days (profile_id, day, started_at, late)
select w.profile_id, (now() at time zone 'Asia/Almaty')::date, now(), false
from public.work_schedule w
where w.removed_at is null
  and w.day = (now() at time zone 'Asia/Almaty')::date
  and (now() at time zone 'Asia/Almaty')::time >= w.starts_at
  and (now() at time zone 'Asia/Almaty')::time < w.ends_at
on conflict (profile_id, day) do nothing;

comment on table public.work_schedule is 'Не используется с 21.11 (график заменён кнопкой «Начать смену», shift_days); хранится как история.';
drop function if exists public.svc_set_schedule(uuid, uuid, jsonb);

-- «На смене» = смена сегодня (по Алматы) начата и не закончена. В полночь кончается сама.
create or replace function app.on_shift(p_profile uuid, p_at timestamptz default now()) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.shift_days s
    where s.profile_id = p_profile
      and s.day = (p_at at time zone 'Asia/Almaty')::date
      and s.ended_at is null
      and s.started_at <= p_at
  )
$$;

-- Начать / закончить смену. Себе — менеджер и руководитель; любому — руководитель (забыл закончить, ушёл домой).
create or replace function public.svc_set_shift(p_actor uuid, p_profile uuid, p_on boolean) returns boolean
language plpgsql set search_path = '' as $$
declare
  v_local timestamp := now() at time zone 'Asia/Almaty';
  v_role text;
  v_late boolean;
begin
  perform app.set_actor(p_actor);
  select p.role::text into v_role from public.profiles p where p.id = p_actor and p.active;
  if v_role is null or v_role not in ('admin', 'manager') or (p_actor <> p_profile and v_role <> 'admin') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_profile and p.active and p.role in ('admin', 'manager')) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  if p_on then
    -- опоздал: рабочий день и начал позже начала дня (9:00 — вовремя, 9:01 — опоздал)
    select extract(isodow from v_local)::smallint = any (s.work_days) and date_trunc('minute', v_local)::time > s.work_start
    into v_late
    from public.settings s where s.id;
    insert into public.shift_days as d (profile_id, day, started_at, late)
    values (p_profile, v_local::date, now(), coalesce(v_late, false))
    on conflict (profile_id, day) do update set ended_at = null, resumed_at = now()
    where d.ended_at is not null;
  else
    update public.shift_days set ended_at = now()
    where profile_id = p_profile and day = v_local::date and ended_at is null;
  end if;
  return app.on_shift(p_profile);
end
$$;
revoke all on function public.svc_set_shift(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.svc_set_shift(uuid, uuid, boolean) to service_role;

-- ── Круг с учётом опозданий ──
-- Счётчик заявок за день — в app.lead_rotation (кто последним получил — там же).
alter table app.lead_rotation
  add column day date,
  add column day_count integer not null default 0;

-- +1 заявка сотруднику сегодня (раздал круг или взял сам из очереди)
create or replace function app.rotation_bump(p_profile uuid) returns void
language sql set search_path = '' as $$
  insert into app.lead_rotation as r (profile_id, last_assigned_at, day, day_count)
  values (p_profile, clock_timestamp(), (now() at time zone 'Asia/Almaty')::date, 1)
  on conflict (profile_id) do update set
    last_assigned_at = excluded.last_assigned_at,
    day_count = case when r.day = excluded.day then r.day_count + 1 else 1 end,
    day = excluded.day
$$;

-- Следующий по кругу среди тех, кто на смене: меньше всего заявок за сегодня относительно своей доли
-- (опоздавшему доля — settings.late_lead_share), при равенстве — кто дольше без заявки. null — круг выключен или
-- на смене никого: заявка ждёт в очереди.
create or replace function app.next_lead_owner() returns uuid
language plpgsql set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Almaty')::date;
  v_share numeric;
  v_id uuid;
begin
  if not coalesce((select s.auto_assign_leads from public.settings s where s.id), false) then
    return null;
  end if;
  select s.late_lead_share / 100.0 into v_share from public.settings s where s.id;
  perform pg_advisory_xact_lock(hashtextextended('lead_rotation', 0));
  select p.id into v_id
  from public.profiles p
  join public.shift_days sd on sd.profile_id = p.id and sd.day = v_today and sd.ended_at is null and sd.started_at <= now()
  left join app.lead_rotation r on r.profile_id = p.id
  where p.active and p.auto_assign and p.role in ('admin', 'manager') and p.team = 'sales'
  order by (case when r.day = v_today then r.day_count else 0 end + 1) / (case when sd.late then coalesce(v_share, 0.5) else 1 end),
           r.last_assigned_at nulls first, p.full_name, p.id
  limit 1;
  if v_id is null then
    return null;
  end if;
  perform app.rotation_bump(v_id);
  return v_id;
end
$$;

-- Ночная очередь ждёт опоздавших: в рабочий день — до начала дня + shift_grace_minutes; в выходной — не ждёт.
create or replace function app.lead_queue_open(p_now timestamptz default now()) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((
    select not (extract(isodow from (p_now at time zone 'Asia/Almaty'))::smallint = any (s.work_days))
        or (p_now at time zone 'Asia/Almaty')::time >= s.work_start + make_interval(mins => s.shift_grace_minutes)
    from public.settings s where s.id
  ), true)
$$;

-- ── Журнал полученных лидов ──
-- via: rotation — раздал круг; queue — из ночной очереди; call — взял трубку; manual — взял сам или назначил
-- руководитель; returning — повторный клиент вернулся к прежнему менеджеру (не новый лид, в план не идёт);
-- history — заявки до 21.11 (перенесены по нынешнему ответственному и дате создания сделки).
create table public.lead_assignments (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals (id) on delete restrict,
  profile_id uuid not null references public.profiles (id) on delete restrict,
  via text not null check (via in ('rotation', 'queue', 'call', 'manual', 'returning', 'history')),
  assigned_at timestamptz not null default now()
);
comment on table public.lead_assignments is 'Кому и как досталась новая заявка (для плана лидов в КПИ). Только пополняется.';
create index lead_assignments_profile_idx on public.lead_assignments (profile_id, assigned_at);
create index lead_assignments_deal_idx on public.lead_assignments (deal_id);
create trigger lead_assignments_no_delete before delete on public.lead_assignments
  for each row execute function app.tg_no_delete();

alter table public.lead_assignments enable row level security;
revoke all on public.lead_assignments from public, anon, authenticated, service_role;
grant select on public.lead_assignments to authenticated;
grant select, insert on public.lead_assignments to service_role;
create policy lead_assignments_select on public.lead_assignments for select to authenticated
  using (profile_id = (select auth.uid()) or (select app.effective_role()) = 'admin');

-- История с перехода на CRM: новые заявки, созданные в CRM (не перенос из amoCRM), — по нынешнему ответственному.
-- Клиент, у которого уже была сделка раньше, — повторный (в план лидов не идёт).
insert into public.lead_assignments (deal_id, profile_id, via, assigned_at)
select d.id, d.owner_id,
       case when exists (select 1 from public.deals p where p.contact_id = d.contact_id and p.created_at < d.created_at) then 'returning' else 'history' end,
       d.created_at
from public.deals d
where d.imported_at is null and d.owner_id is not null and d.source_channel not in ('manual', 'walk_in', 'referral', 'amo_import');

-- Новая заявка получила ответственного → в журнал. Свои сделки, заведённые вручную (manual, walk_in, referral),
-- и перенос из amoCRM — не лиды. Передача сделки руководителем от одного к другому — не новый лид.
create or replace function app.tg_deals_lead_log() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_via text := nullif(current_setting('app.lead_via', true), '');
begin
  if app.is_import() or new.imported_at is not null or new.owner_id is null
     or new.source_channel in ('manual', 'walk_in', 'referral', 'amo_import') then
    return null;
  end if;
  if tg_op = 'UPDATE' and (new.owner_id is not distinct from old.owner_id or (old.owner_id is not null and v_via is null)) then
    return null;
  end if;
  insert into public.lead_assignments (deal_id, profile_id, via) values (new.id, new.owner_id, coalesce(v_via, 'manual'));
  return null;
end
$$;
revoke all on function app.tg_deals_lead_log() from public;
create trigger deals_lead_log after insert or update of owner_id on public.deals
  for each row execute function app.tg_deals_lead_log();

-- ── Повторный клиент ──
alter table public.deals add column repeat_of uuid references public.deals (id);
comment on column public.deals.repeat_of is 'Повторный заказ: прошлая завершённая сделка этого клиента.';

-- Нет открытой сделки у клиента, но раньше была: «Отказ» — вернуть её в работу, «Завершено» — повторный заказ.
-- Пусто — сделок не было (вызывающий создаёт новую по кругу).
create or replace function app.returning_deal(p_contact uuid, p_channel uuid, p_source public.source_channel, p_at timestamptz)
returns table (deal_id uuid, deal_number bigint)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_prev record;
  v_owner uuid;
  v_keep boolean;
  v_pipeline uuid;
  v_stage uuid;
  v_id uuid;
  v_number bigint;
begin
  select d.id, d.number, d.status, d.owner_id into v_prev
  from public.deals d
  where d.contact_id = p_contact and d.archived_at is null
  order by d.created_at desc, d.id desc
  limit 1;
  if v_prev.id is null or v_prev.status = 'open' then
    return;
  end if;

  -- прежний ответственный — если работает в отделе продаж
  select p.id into v_owner from public.profiles p
  where p.id = v_prev.owner_id and p.active and p.role in ('admin', 'manager') and p.team = 'sales';
  v_keep := v_owner is not null;
  if not v_keep then
    v_owner := app.next_lead_owner();
  end if;

  select pp.id into v_pipeline from public.pipelines pp where pp.is_default and pp.archived_at is null;
  select s.id into v_stage from public.pipeline_stages s where s.pipeline_id = v_pipeline and s.code = 'new';

  perform set_config('app.stage_source', 'system', true);
  perform set_config('app.lead_via', case when v_keep then 'returning' else 'rotation' end, true);
  if v_prev.status = 'lost' then
    update public.deals set pipeline_id = v_pipeline, stage_id = v_stage, owner_id = v_owner, shared = false
    where id = v_prev.id;
    v_id := v_prev.id;
    v_number := v_prev.number;
    insert into public.notes (deal_id, contact_id, kind, body)
    values (v_id, p_contact, 'system', 'Клиент снова обратился — сделка возвращена в работу из «Отказа».');
  else
    insert into public.deals (contact_id, pipeline_id, stage_id, source_channel, channel_id, first_touch_at, owner_id, repeat_of)
    values (p_contact, v_pipeline, v_stage, p_source, p_channel, p_at, v_owner, v_prev.id)
    returning id, number into v_id, v_number;
    insert into public.notes (deal_id, contact_id, kind, body)
    values (v_id, p_contact, 'system', format('Повторное обращение: клиент уже покупал — сделка №%s.', v_prev.number));
  end if;
  perform set_config('app.lead_via', '', true);
  perform set_config('app.stage_source', '', true);

  if v_owner is null then
    -- круг выключен или никого на смене — ждёт в очереди (новую сделку туда ставит триггер вставки)
    insert into app.lead_queue (deal_id) values (v_id) on conflict do nothing;
  elsif v_keep then
    perform app.notify(v_owner, 'deal_returned', v_id,
      case when v_prev.status = 'lost' then format('Клиент вернулся: сделка №%s снова в работе', v_number)
           else format('Повторный заказ: сделка №%s', v_number) end,
      null, format('/deals/%s', v_number), format('ret:%s:%s', v_id, extract(epoch from now())::bigint));
  end if;
  return query select v_id, v_number;
end
$$;

-- Переписка: повторный клиент → его прежняя сделка (или повторный заказ); иначе новая по кругу.
create or replace function app.chat_create_deal(p_contact_id uuid, p_channel_id uuid, p_at timestamptz, p_chat_type text)
returns table (deal_id uuid, deal_number bigint)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_pipeline_id uuid;
  v_stage_id uuid;
  v_id uuid;
  v_number bigint;
begin
  select r.deal_id, r.deal_number into v_id, v_number from app.returning_deal(p_contact_id, p_channel_id, app.chat_source(p_chat_type), p_at) r;
  if v_id is not null then
    return query select v_id, v_number;
    return;
  end if;
  select p.id into v_pipeline_id from public.pipelines p where p.is_default and p.archived_at is null;
  select s.id into v_stage_id from public.pipeline_stages s where s.pipeline_id = v_pipeline_id and s.code = 'new';
  perform set_config('app.stage_source', 'system', true);
  perform set_config('app.lead_via', 'rotation', true);
  insert into public.deals (contact_id, pipeline_id, stage_id, source_channel, channel_id, first_touch_at, owner_id)
  values (p_contact_id, v_pipeline_id, v_stage_id, app.chat_source(p_chat_type), p_channel_id, p_at, app.next_lead_owner())
  returning id, number into v_id, v_number;
  perform set_config('app.lead_via', '', true);
  perform set_config('app.stage_source', '', true);
  return query select v_id, v_number;
end
$$;

-- Звонок: повторный клиент → прежняя сделка; иначе новая без ответственного (её получит тот, кто взял трубку).
create or replace function app.call_create_deal(p_contact_id uuid, p_at timestamptz)
returns table (deal_id uuid, deal_number bigint)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_pipeline_id uuid;
  v_stage_id uuid;
  v_id uuid;
  v_number bigint;
begin
  select r.deal_id, r.deal_number into v_id, v_number from app.returning_deal(p_contact_id, null, 'phone', p_at) r;
  if v_id is not null then
    return query select v_id, v_number;
    return;
  end if;
  select p.id into v_pipeline_id from public.pipelines p where p.is_default and p.archived_at is null;
  select s.id into v_stage_id from public.pipeline_stages s where s.pipeline_id = v_pipeline_id and s.code = 'new';
  perform set_config('app.stage_source', 'system', true);
  insert into public.deals (contact_id, pipeline_id, stage_id, source_channel, first_touch_at)
  values (p_contact_id, v_pipeline_id, v_stage_id, 'phone', p_at)
  returning id, number into v_id, v_number;
  perform set_config('app.stage_source', '', true);
  return query select v_id, v_number;
end
$$;

-- Звонок по новой заявке: взял трубку — его сделка (call); пропущенный — следующему по кругу (rotation).
create or replace function app.tg_calls_deal_owner() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_owner uuid;
  v_via text := 'call';
begin
  if not new.deal_created or new.deal_id is null then
    return null;
  end if;
  if new.employee_id is not null and old.employee_id is null then
    select p.id into v_owner from public.profiles p where p.id = new.employee_id and p.active and p.role in ('admin', 'manager');
  end if;
  if v_owner is null and new.status = 'ended' and old.status <> 'ended'
     and exists (select 1 from public.deals d where d.id = new.deal_id and d.owner_id is null and d.status = 'open' and d.archived_at is null) then
    v_owner := app.next_lead_owner();
    v_via := 'rotation';
  end if;
  if v_owner is not null then
    perform set_config('app.lead_via', v_via, true);
    update public.deals set owner_id = v_owner
    where id = new.deal_id and owner_id is null and status = 'open' and archived_at is null;
    perform set_config('app.lead_via', '', true);
  end if;
  return null;
end
$$;

-- «Взять эту сделку»: взял ничью — это его заявка за сегодня (круг учитывает).
create or replace function public.svc_take_deal(p_actor uuid, p_deal_id uuid) returns integer
language plpgsql set search_path = '' as $$
declare
  v_was_unowned boolean;
  v_version integer;
begin
  perform app.set_actor(p_actor);
  select d.owner_id is null into v_was_unowned from public.deals d where d.id = p_deal_id for update;
  update public.deals set owner_id = p_actor, shared = false
  where id = p_deal_id and status = 'open' and archived_at is null
    and (owner_id is null or (shared and app.shared_pool_open()))
  returning version into v_version;
  if v_version is null then
    raise exception 'already_taken' using errcode = 'P0001';
  end if;
  delete from app.lead_queue where deal_id = p_deal_id;
  if v_was_unowned then
    perform app.rotation_bump(p_actor);
  end if;
  return v_version;
end
$$;

-- Ночная очередь: ждёт опоздавших до начала дня + shift_grace_minutes, потом — по кругу тем, кто на смене.
-- p_now — для проверок (крон вызывает без аргумента).
drop function public.svc_distribute_lead_queue();
create function public.svc_distribute_lead_queue(p_now timestamptz default now()) returns integer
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

  if not app.lead_queue_open(p_now) then
    return 0;
  end if;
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
    perform set_config('app.lead_via', 'queue', true);
    update public.deals set owner_id = v_owner
    where id = v_q.deal_id and owner_id is null and status = 'open' and archived_at is null;
    perform set_config('app.lead_via', '', true);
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
revoke all on function public.svc_distribute_lead_queue(timestamptz) from public, anon, authenticated;
grant execute on function public.svc_distribute_lead_queue(timestamptz) to service_role;

-- ── Заявки с сайта: повторный клиент → прежняя сделка ──
create or replace function public.svc_ingest_site_lead(p jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_id uuid;
  v_phone text := nullif(p ->> 'phone', '');
  v_email text := left(nullif(btrim(p ->> 'email'), ''), 254);
  v_name text := left(coalesce(btrim(p ->> 'name'), ''), 120);
  v_contact uuid;
  v_deal uuid;
  v_number bigint;
  v_owner uuid;
  v_created boolean := false;
  v_pipeline_id uuid;
  v_stage_id uuid;
begin
  if v_phone is null and v_email is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  insert into public.site_leads (dedupe_key, payload)
  values (p ->> 'dedupe_key', coalesce(p -> 'payload', '{}'::jsonb))
  on conflict (dedupe_key) do nothing
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('status', 'duplicate');
  end if;

  if v_phone is not null then
    perform pg_advisory_xact_lock(hashtextextended('contact_phone:' || v_phone, 0));
    v_contact := app.contact_by_phone(v_phone);
  end if;
  if v_contact is null then
    insert into public.contacts (full_name, phone_e164, email, source_channel)
    values (v_name, v_phone, v_email, 'website')
    returning id into v_contact;
  elsif v_name <> '' then
    update public.contacts set full_name = v_name where id = v_contact and full_name = '';
  end if;

  select d.id, d.number, d.owner_id into v_deal, v_number, v_owner
  from public.deals d
  where d.contact_id = v_contact and d.status = 'open' and d.archived_at is null
  order by d.updated_at desc
  limit 1;

  if v_deal is null then
    select r.deal_id, r.deal_number into v_deal, v_number from app.returning_deal(v_contact, null, 'website', now()) r;
    v_created := v_deal is not null;
  end if;
  if v_deal is null then
    select pp.id into v_pipeline_id from public.pipelines pp where pp.is_default and pp.archived_at is null;
    select s.id into v_stage_id from public.pipeline_stages s where s.pipeline_id = v_pipeline_id and s.code = 'new';
    perform set_config('app.stage_source', 'system', true);
    perform set_config('app.lead_via', 'rotation', true);
    insert into public.deals (contact_id, pipeline_id, stage_id, source_channel, first_touch_at, title, owner_id)
    values (v_contact, v_pipeline_id, v_stage_id, 'website', now(), left(coalesce(p ->> 'title', ''), 160), app.next_lead_owner())
    returning id, number into v_deal, v_number;
    perform set_config('app.lead_via', '', true);
    perform set_config('app.stage_source', '', true);
    v_created := true;
  elsif v_owner is not null then
    perform app.notify(v_owner, 'site_lead_repeat', v_deal, format('Повторная заявка с сайта: сделка №%s', v_number),
      nullif(v_name, ''), format('/deals/%s', v_number), format('slr:%s', v_id));
  end if;

  insert into public.notes (deal_id, contact_id, kind, body)
  values (v_deal, v_contact, 'system', left(coalesce(nullif(p ->> 'details', ''), 'Заявка с сайта'), 10000));

  update public.site_leads set contact_id = v_contact, deal_id = v_deal, deal_created = v_created where id = v_id;
  return jsonb_build_object('status', 'created', 'deal_id', v_deal, 'deal_number', v_number, 'deal_created', v_created);
end
$$;
revoke all on function public.svc_ingest_site_lead(jsonb) from public, anon, authenticated;
grant execute on function public.svc_ingest_site_lead(jsonb) to service_role;
