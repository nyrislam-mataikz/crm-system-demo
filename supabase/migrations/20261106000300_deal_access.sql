-- Менеджер видит только свои сделки (решение заказчика от 06.11, раньше все видели всё).
--  • Руководитель (с MFA) и цех (команда «Цех») — все сделки, как раньше.
--  • Менеджер — свои; сделки без ответственного (новые заявки, которые ещё никому не достались) и «общие».
--  • Общие — открытые сделки, что были до этого обновления: их видят все менеджеры, пока кто-нибудь не нажмёт
--    «Взять эту сделку» — после этого она у других пропадает. Руководитель может закончить раздачу (настройка shared_pool):
--    оставшиеся общие остаются у своих ответственных и становятся обычными.
--  • Всё, что относится к сделке (заметки, задачи, оплаты, файлы, замеры, история, переписка, звонки, клиент), видно тому,
--    кто видит сделку.
-- Новые заявки раздаются по кругу только тем, кто «на смене» (кнопка «Начать смену» — на сегодняшний день по Алматы).
-- Если на смене никого (ночь, выходной) — заявка ждёт в очереди без ответственного (её видят все менеджеры и могут взять)
-- и раздаётся по кругу, когда кто-нибудь начнёт смену (через 10 минут, чтобы успели подключиться остальные).

-- ── Общие сделки ──
alter table public.deals add column shared boolean not null default false;
comment on column public.deals.shared is
  'Общая: видна всем менеджерам, пока её не возьмут («Взять эту сделку») или руководитель не закончит раздачу (settings.shared_pool).';
alter table public.settings add column shared_pool boolean not null default true;
comment on column public.settings.shared_pool is 'Общие сделки (deals.shared) видны всем менеджерам. Выключено — каждая остаётся у своего ответственного.';

-- Открытые сделки на момент обновления — общие. Служебная разметка: без журнала, без смены версии и «изменено»
-- (иначе сбился бы порядок «последние изменённые» и открытые формы получили бы конфликт версий).
alter table public.deals disable trigger deals_touch;
alter table public.deals disable trigger deals_version;
alter table public.deals disable trigger deals_audit;
alter table public.deals disable trigger deals_history;
alter table public.deals disable trigger deals_stage;
update public.deals set shared = true where status = 'open' and archived_at is null;
alter table public.deals enable trigger deals_touch;
alter table public.deals enable trigger deals_version;
alter table public.deals enable trigger deals_audit;
alter table public.deals enable trigger deals_history;
alter table public.deals enable trigger deals_stage;

create index deals_shared_idx on public.deals (stage_id) where shared and status = 'open' and archived_at is null;

-- ── Кто что видит ──

-- приложению нужно знать команду сотрудника (цех видит все сделки) и в круге ли он (кнопка «Начать смену»)
grant select (team, auto_assign) on public.profiles to authenticated;

-- Видит все сделки: руководитель с подтверждённым входом (MFA) и сотрудники цеха.
create or replace function app.sees_all_deals() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
             when p.role = 'admin' then coalesce((select auth.jwt()) ->> 'aal', 'aal1') = 'aal2'
             when p.role = 'manager' then p.team = 'workshop'
             else false
           end
    from public.profiles p
    where p.id = (select auth.uid()) and p.active
  ), false)
$$;
revoke all on function app.sees_all_deals() from public;
grant execute on function app.sees_all_deals() to authenticated, service_role;

create or replace function app.shared_pool_open() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select s.shared_pool from public.settings s where s.id), false)
$$;
revoke all on function app.shared_pool_open() from public;
grant execute on function app.shared_pool_open() to authenticated, service_role;

-- Есть ли у клиента сделки вообще (без учёта прав): клиент без сделок (новый номер в переписке, звонок без сделки)
-- виден всем менеджерам — он ещё ничей.
create or replace function app.contact_has_deals(p_contact_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.deals d where d.contact_id = p_contact_id)
$$;
revoke all on function app.contact_has_deals(uuid) from public;
grant execute on function app.contact_has_deals(uuid) to authenticated, service_role;

drop policy deals_select on public.deals;
create policy deals_select on public.deals for select to authenticated
  using (
    (select app.sees_all_deals())
    or (
      (select app.effective_role()) = 'manager'
      and (
        owner_id = (select auth.uid())
        or (status = 'open' and archived_at is null and (owner_id is null or (shared and (select app.shared_pool_open()))))
      )
    )
  );

drop policy contacts_select on public.contacts;
create policy contacts_select on public.contacts for select to authenticated
  using (
    (select app.sees_all_deals())
    or (
      (select app.effective_role()) = 'manager'
      and (exists (select 1 from public.deals d where d.contact_id = contacts.id) or not app.contact_has_deals(contacts.id))
    )
  );

-- то, что принадлежит сделке: видно тому, кто видит сделку (подзапрос к deals идёт с её RLS)
drop policy deal_stage_history_select on public.deal_stage_history;
create policy deal_stage_history_select on public.deal_stage_history for select to authenticated
  using ((select app.sees_all_deals()) or exists (select 1 from public.deals d where d.id = deal_stage_history.deal_id));

drop policy deal_events_select on public.deal_events;
create policy deal_events_select on public.deal_events for select to authenticated
  using ((select app.sees_all_deals()) or exists (select 1 from public.deals d where d.id = deal_events.deal_id));

drop policy deal_payments_select on public.deal_payments;
create policy deal_payments_select on public.deal_payments for select to authenticated
  using ((select app.sees_all_deals()) or exists (select 1 from public.deals d where d.id = deal_payments.deal_id));

drop policy notes_select on public.notes;
create policy notes_select on public.notes for select to authenticated
  using (
    (select app.sees_all_deals())
    or (
      (select app.effective_role()) = 'manager'
      and case
            when deal_id is not null then exists (select 1 from public.deals d where d.id = notes.deal_id)
            else exists (select 1 from public.contacts c where c.id = notes.contact_id)
          end
    )
  );

drop policy deal_files_select on public.deal_files;
create policy deal_files_select on public.deal_files for select to authenticated
  using (deleted_at is null and ((select app.sees_all_deals()) or exists (select 1 from public.deals d where d.id = deal_files.deal_id)));

drop policy deal_extra_orders_select on public.deal_extra_orders;
create policy deal_extra_orders_select on public.deal_extra_orders for select to authenticated
  using (
    (select app.effective_role()) in ('admin', 'manager')
    and deleted_at is null
    and exists (select 1 from public.deals d where d.id = deal_extra_orders.deal_id)
  );

drop policy deal_door_wishes_select on public.deal_door_wishes;
create policy deal_door_wishes_select on public.deal_door_wishes for select to authenticated
  using (
    (select app.effective_role()) in ('admin', 'manager')
    and deleted_at is null
    and exists (select 1 from public.deals d where d.id = deal_door_wishes.deal_id)
  );

-- Задачи: свои (назначенные мне) — всегда; задачи сделок, которые я вижу; руководитель и цех — все.
drop policy tasks_select on public.tasks;
create policy tasks_select on public.tasks for select to authenticated
  using (
    (select app.sees_all_deals())
    or (assignee_id = (select auth.uid()) and (select app.effective_role()) is not null)
    or ((select app.effective_role()) = 'manager' and deal_id is not null and exists (select 1 from public.deals d where d.id = tasks.deal_id))
  );

-- Замеры: по сделке; замерщик — свои назначенные (не «ожидающие»).
drop policy measurements_select on public.measurements;
create policy measurements_select on public.measurements for select to authenticated
  using (
    (select app.sees_all_deals())
    or ((select app.effective_role()) = 'manager' and exists (select 1 from public.deals d where d.id = measurements.deal_id))
    or ((select app.effective_role()) = 'measurer' and measurer_id = (select auth.uid()) and status <> 'pending')
  );

-- Переписка: чат сделки — тому, кто видит сделку; чат без сделки — тому, кто видит клиента.
drop policy chat_threads_select on public.chat_threads;
create policy chat_threads_select on public.chat_threads for select to authenticated
  using (
    (select app.sees_all_deals())
    or (
      (select app.effective_role()) = 'manager'
      and case
            when deal_id is not null then exists (select 1 from public.deals d where d.id = chat_threads.deal_id)
            else exists (select 1 from public.contacts c where c.id = chat_threads.contact_id)
          end
    )
  );

drop policy chat_messages_select on public.chat_messages;
create policy chat_messages_select on public.chat_messages for select to authenticated
  using ((select app.sees_all_deals()) or exists (select 1 from public.chat_threads t where t.id = chat_messages.thread_id));

drop policy contact_handles_select on public.contact_handles;
create policy contact_handles_select on public.contact_handles for select to authenticated
  using ((select app.sees_all_deals()) or exists (select 1 from public.contacts c where c.id = contact_handles.contact_id));

-- Звонки: свои (я говорил); звонки сделок и клиентов, которых я вижу; звонки с незнакомых номеров — всем.
drop policy calls_select on public.calls;
create policy calls_select on public.calls for select to authenticated
  using (
    (select app.sees_all_deals())
    or (
      (select app.effective_role()) = 'manager'
      and (
        employee_id = (select auth.uid())
        or case
             when deal_id is not null then exists (select 1 from public.deals d where d.id = calls.deal_id)
             when contact_id is not null then exists (select 1 from public.contacts c where c.id = calls.contact_id)
             else true
           end
      )
    )
  );

-- ── Доска: признак «общая» (с учётом того, идёт ли раздача) — новая колонка в конец ──
create or replace view public.deal_board_items with (security_invoker = true) as
select
  d.id,
  d.number,
  d.title,
  d.pipeline_id,
  d.stage_id,
  d.status,
  d.owner_id,
  o.full_name as owner_name,
  d.amount,
  d.currency,
  d.source_channel,
  d.stage_changed_at,
  d.created_at,
  d.updated_at,
  d.closed_at,
  d.archived_at,
  d.version,
  c.id as contact_id,
  c.full_name as contact_name,
  c.phone_e164 as contact_phone,
  f.net_paid,
  f.required_prepayment,
  m.id as measurement_id,
  m.status as measurement_status,
  m.due_on as measurement_due_on,
  m.scheduled_start as measurement_start,
  d.contract_number,
  t.next_task_at,
  coalesce(t.open_tasks, 0) as open_tasks,
  (d.shared and d.status = 'open' and d.archived_at is null and (select app.shared_pool_open())) as shared
from public.deals d
join public.contacts c on c.id = d.contact_id
left join public.profiles o on o.id = d.owner_id
left join public.deal_financials f on f.deal_id = d.id
left join lateral (
  select mm.id, mm.status, mm.due_on, mm.scheduled_start
  from public.measurements mm
  where mm.deal_id = d.id and mm.status in ('pending', 'scheduled')
  order by mm.created_at desc
  limit 1
) m on true
left join lateral (
  select min(tt.due_at) as next_task_at, count(*)::int as open_tasks
  from public.tasks tt
  where tt.deal_id = d.id and tt.status = 'open'
) t on true;

-- ── Смена ──
-- Одна строка на сотрудника: «на смене» = смена начата сегодня (по Алматы) и не закончена. В полночь смена кончается сама.
create table public.work_shifts (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null unique references public.profiles (id) on delete restrict,
  started_at timestamptz not null,
  ended_at timestamptz,
  updated_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at)
);
comment on table public.work_shifts is 'Смена сотрудника (кнопка «Начать смену»): новые заявки по кругу раздаются только тем, кто на смене.';
create trigger work_shifts_touch before update on public.work_shifts
  for each row execute function app.tg_touch_updated_at();
create trigger work_shifts_no_delete before delete on public.work_shifts
  for each row execute function app.tg_no_delete();
create trigger work_shifts_audit after insert or update on public.work_shifts
  for each row execute function app.tg_audit();

alter table public.work_shifts enable row level security;
revoke all on public.work_shifts from public, anon, authenticated, service_role;
grant select on public.work_shifts to authenticated;
grant select, insert, update on public.work_shifts to service_role;
-- кто на смене — видят руководитель и менеджеры (свою и коллег), остальные — только свою
create policy work_shifts_select on public.work_shifts for select to authenticated
  using (profile_id = (select auth.uid()) or (select app.effective_role()) in ('admin', 'manager'));

create or replace function app.on_shift(p_profile uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.work_shifts s
    where s.profile_id = p_profile
      and s.ended_at is null
      and (s.started_at at time zone 'Asia/Almaty')::date = (now() at time zone 'Asia/Almaty')::date
  )
$$;

-- Начать / закончить смену (себе — менеджер; любому — руководитель: проверка роли в приложении).
create or replace function public.svc_set_shift(p_actor uuid, p_profile uuid, p_on boolean) returns boolean
language plpgsql set search_path = '' as $$
begin
  perform app.set_actor(p_actor);
  if not exists (select 1 from public.profiles p where p.id = p_profile and p.active and p.role in ('admin', 'manager')) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if p_on then
    insert into public.work_shifts (profile_id, started_at) values (p_profile, now())
    on conflict (profile_id) do update set started_at = now(), ended_at = null
    -- уже на смене сегодня — ничего не меняем (повторное нажатие не сдвигает начало)
    where not app.on_shift(p_profile);
  else
    update public.work_shifts set ended_at = now() where profile_id = p_profile and ended_at is null;
  end if;
  return app.on_shift(p_profile);
end
$$;
revoke all on function public.svc_set_shift(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.svc_set_shift(uuid, uuid, boolean) to service_role;

-- ── Круг заявок: только тем, кто на смене ──
-- Следующий по кругу: тот, кто дольше всех не получал заявку (новенький — сразу, у него ещё не было).
-- null — круг выключен или на смене никого: заявка ждёт в очереди.
create or replace function app.next_lead_owner() returns uuid
language plpgsql set search_path = '' as $$
declare
  v_id uuid;
begin
  if not coalesce((select s.auto_assign_leads from public.settings s where s.id), false) then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('lead_rotation', 0));
  select p.id into v_id
  from public.profiles p
  left join app.lead_rotation r on r.profile_id = p.id
  where p.active and p.auto_assign and p.role in ('admin', 'manager') and p.team = 'sales' and app.on_shift(p.id)
  order by r.last_assigned_at nulls first, p.full_name, p.id
  limit 1;
  if v_id is null then
    return null;
  end if;
  insert into app.lead_rotation (profile_id, last_assigned_at) values (v_id, clock_timestamp())
  on conflict (profile_id) do update set last_assigned_at = excluded.last_assigned_at;
  return v_id;
end
$$;

-- Очередь: сделки, созданные без ответственного (заявка ночью, никого на смене, круг выключен).
create table app.lead_queue (
  deal_id uuid primary key references public.deals (id),
  queued_at timestamptz not null default now()
);
alter table app.lead_queue enable row level security;
revoke all on app.lead_queue from public, anon, authenticated;
grant select, insert, delete on app.lead_queue to service_role;

create or replace function app.tg_deals_queue() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not app.is_import() and new.owner_id is null and new.status = 'open' and new.archived_at is null then
    insert into app.lead_queue (deal_id) values (new.id) on conflict do nothing;
  end if;
  return null;
end
$$;
create trigger deals_queue after insert on public.deals
  for each row execute function app.tg_deals_queue();

-- Раздать очередь по кругу тем, кто на смене (крон раз в 5 минут). Ждём 10 минут после начала первой смены дня,
-- чтобы ночные заявки не достались все одному — тому, кто пришёл первым. Сделку, по которой ещё идёт звонок,
-- не трогаем: её получит тот, кто ответит. Пропущенный звонок по сделке → задача «Перезвонить» новому ответственному.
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
    select 1 from public.profiles p join public.work_shifts s on s.profile_id = p.id
    where p.active and p.auto_assign and p.role in ('admin', 'manager') and p.team = 'sales'
      and app.on_shift(p.id) and s.started_at <= now() - interval '10 minutes'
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

-- ── «Взять эту сделку» ──
-- Атомарно: только открытая сделка без ответственного или общая. Своя общая — просто перестаёт быть общей.
-- Взятая из очереди заявка ставит менеджера в конец круга, как будто её выдал круг.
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
    insert into app.lead_rotation (profile_id, last_assigned_at) values (p_actor, clock_timestamp())
    on conflict (profile_id) do update set last_assigned_at = excluded.last_assigned_at;
  end if;
  return v_version;
end
$$;
revoke all on function public.svc_take_deal(uuid, uuid) from public, anon, authenticated;
grant execute on function public.svc_take_deal(uuid, uuid) to service_role;

-- ── Сделку передали другому — её открытые задачи прежнего ответственного переходят новому ──
-- (иначе у прежнего остались бы задачи по сделке, которую он больше не видит)
create or replace function app.tg_deals_owner_tasks() returns trigger
language plpgsql set search_path = '' as $$
begin
  if app.is_import() or old.owner_id is null or new.owner_id is null or new.owner_id = old.owner_id then
    return null;
  end if;
  update public.tasks set assignee_id = new.owner_id
  where deal_id = new.id and status = 'open' and assignee_id = old.owner_id;
  return null;
end
$$;
create trigger deals_owner_tasks after update of owner_id on public.deals
  for each row execute function app.tg_deals_owner_tasks();
