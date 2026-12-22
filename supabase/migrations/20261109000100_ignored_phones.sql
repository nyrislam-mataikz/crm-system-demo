-- «Не заявки»: номера, с которых входящие не становятся новыми заявками. Это телефоны сотрудников и руководителей
-- (profiles.phone_e164 — руководитель вносит их в «Команде») и отдельный список руководителя (поставщики, партнёры,
-- родственники, служебные номера). Клиент с таким номером — «внутренний» (contacts.is_internal):
--  • сообщение в WhatsApp и звонок не создают сделку «Новая заявка» (это уже умели ingest переписки и звонков);
--  • чат не получает отметку «без ответа» и не попадает в счётчик;
--  • ИИ-помощник таким номерам не отвечает.
-- Признак выводится из списка и пересчитывается сам: номер добавили — контакт стал внутренним, убрали — снова обычный.
-- Уже созданные сделки не трогаем (их закрывает руководитель).

create table public.ignored_phones (
  id uuid primary key default gen_random_uuid(),
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  label text not null check (char_length(label) between 1 and 120),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id),
  check ((deleted_at is null) = (deleted_by is null))
);
create unique index ignored_phones_phone_uq on public.ignored_phones (phone_e164) where deleted_at is null;

create or replace function app.tg_ignored_phones_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.phone_e164 <> old.phone_e164 or new.created_by <> old.created_by or new.created_at <> old.created_at or old.deleted_at is not null then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger ignored_phones_guard before update on public.ignored_phones
  for each row execute function app.tg_ignored_phones_guard();
create trigger ignored_phones_touch before update on public.ignored_phones
  for each row execute function app.tg_touch_updated_at();
create trigger ignored_phones_no_delete before delete on public.ignored_phones
  for each row execute function app.tg_no_delete();
create trigger ignored_phones_audit after insert or update on public.ignored_phones
  for each row execute function app.tg_audit();

alter table public.ignored_phones enable row level security;
revoke all on public.ignored_phones from public, anon, authenticated, service_role;
grant select on public.ignored_phones to authenticated;
grant select, insert, update on public.ignored_phones to service_role;
create policy ignored_phones_select on public.ignored_phones for select to authenticated
  using ((select app.effective_role()) = 'admin' and deleted_at is null);

-- ── Какие номера «не заявки» ──
create or replace function app.ignored_phone_set() returns text[]
language sql stable set search_path = '' as $$
  select coalesce(array_agg(distinct x.p), '{}')
  from (
    select i.phone_e164 as p from public.ignored_phones i where i.deleted_at is null
    union all
    select p.phone_e164 from public.profiles p where p.phone_e164 is not null
  ) x
$$;

-- контакт внутренний, если любой его номер в списке
create or replace function app.tg_contacts_internal() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_set text[] := app.ignored_phone_set();
begin
  new.is_internal := (new.phone_e164 is not null and new.phone_e164 = any (v_set)) or coalesce(new.phones_extra, '{}') && v_set;
  return new;
end
$$;
create trigger contacts_internal before insert or update of phone_e164, phones_extra, is_internal on public.contacts
  for each row execute function app.tg_contacts_internal();

-- пересчитать всех клиентов после изменения списка (затрагивает только тех, у кого признак меняется)
create or replace function app.sync_internal_contacts() returns void
language plpgsql set search_path = '' as $$
declare
  v_set text[] := app.ignored_phone_set();
begin
  update public.contacts c
  set is_internal = ((c.phone_e164 is not null and c.phone_e164 = any (v_set)) or coalesce(c.phones_extra, '{}') && v_set)
  where c.is_internal is distinct from ((c.phone_e164 is not null and c.phone_e164 = any (v_set)) or coalesce(c.phones_extra, '{}') && v_set);
  -- у внутренних не висит «без ответа»
  update public.chat_threads t set awaiting_reply_since = null
  from public.contacts c
  where c.id = t.contact_id and c.is_internal and t.awaiting_reply_since is not null;
end
$$;

create or replace function app.tg_sync_internal_contacts() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform app.sync_internal_contacts();
  return null;
end
$$;
create trigger ignored_phones_sync after insert or update on public.ignored_phones
  for each statement execute function app.tg_sync_internal_contacts();
create trigger profiles_phone_sync after insert or update of phone_e164 on public.profiles
  for each statement execute function app.tg_sync_internal_contacts();

-- ── Чат внутреннего номера не «ждёт ответа» ──
create or replace function app.tg_chat_threads_internal() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.awaiting_reply_since is not null
     and (tg_op = 'INSERT' or old.awaiting_reply_since is null)
     and exists (select 1 from public.contacts c where c.id = new.contact_id and c.is_internal) then
    new.awaiting_reply_since := null;
  end if;
  return new;
end
$$;
create trigger chat_threads_internal before insert or update of awaiting_reply_since on public.chat_threads
  for each row execute function app.tg_chat_threads_internal();

-- ── ИИ не отвечает внутренним номерам ──
create or replace function public.svc_ai_enqueue(p_thread_ids uuid[], p_delay_sec int) returns int
language plpgsql set search_path = '' as $$
declare
  v_s record;
  v_delay int;
begin
  select s.enabled, s.reply_delay_sec into v_s from public.ai_settings s where s.id;
  if not coalesce(v_s.enabled, false) then
    return 0;
  end if;
  v_delay := greatest(1, least(coalesce(p_delay_sec, v_s.reply_delay_sec, 15), 300));
  insert into app.ai_reply_jobs as j (thread_id, due_at)
  select distinct t, now() + make_interval(secs => v_delay)
  from unnest(p_thread_ids) as t
  where exists (
    select 1 from public.chat_threads c join public.contacts k on k.id = c.contact_id
    where c.id = t and not k.is_internal
  )
  -- взятую в работу задачу не разблокируем: её закончит тот, кто взял, и увидит, что срок сдвинулся
  on conflict (thread_id) do update set due_at = excluded.due_at, attempts = 0;
  return v_delay;
end
$$;
revoke all on function public.svc_ai_enqueue(uuid[], int) from public, anon, authenticated;
grant execute on function public.svc_ai_enqueue(uuid[], int) to service_role;

-- ── Звонок с номера сотрудника или из списка не создаёт заявку, даже если клиента с этим номером ещё нет ──
-- (копия svc_ingest_call_event из 20261021002600_svc_calls.sql с одной добавленной проверкой)
create or replace function public.svc_ingest_call_event(p_ev jsonb) returns jsonb
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_ext text := p_ev ->> 'call_id';
  v_event int := (p_ev ->> 'event')::int;
  v_ts timestamptz := (p_ev ->> 'ts')::timestamptz;
  v_inner boolean := coalesce((p_ev ->> 'is_inner')::boolean, false);
  v_src_type int := (p_ev ->> 'src_type')::int;
  v_dst_type int := (p_ev ->> 'dst_type')::int;
  v_short_src text := nullif(p_ev ->> 'short_src', '');
  v_short_dst text := nullif(p_ev ->> 'short_dst', '');
  v_status text := nullif(p_ev ->> 'status', '');
  v_client text := nullif(p_ev ->> 'client_phone', '');
  v_link text := nullif(p_ev ->> 'record_link', '');
  v_call record;
  v_dir text;
  v_req record;
  v_contact uuid;
  v_internal boolean;
  v_deal uuid;
  v_deal_number bigint;
  v_deal_created boolean := false;
  v_auto boolean;
  v_owner uuid;
  v_result text;
  v_answered_at timestamptz;
  v_task uuid;
  v_created boolean := false;
  v_ext_emp text;
begin
  perform set_config('app.actor_id', '', true);
  perform set_config('app.actor_kind', 'webhook', true);
  if v_ext is null or v_event is null or v_ts is null or (p_ev ->> 'dedupe_key') is null then
    raise exception 'invalid' using errcode = '22023';
  end if;

  -- одно событие — один раз (АТС может прислать его снова)
  insert into public.call_events (call_external_id, event, dedupe_key, occurred_at, payload)
  values (v_ext, v_event, p_ev ->> 'dedupe_key', v_ts, coalesce(p_ev -> 'payload', '{}'::jsonb))
  on conflict (dedupe_key) do nothing;
  if not found then
    return jsonb_build_object('status', 'duplicate');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('call:' || v_ext, 0));
  select c.* into v_call from public.calls c where c.external_id = v_ext for update;

  if not found then
    -- Звонок из CRM: менеджер заказал его минуту назад — сначала звонит его телефон, потом клиента
    select r.* into v_req
    from public.call_requests r
    where r.status = 'requested' and r.created_at > now() - interval '2 minutes'
      and r.employee_ext in (v_short_src, v_short_dst)
      and (r.client_phone = v_client or coalesce((p_ev ->> 'callback')::boolean, false))
    order by r.created_at desc
    limit 1
    for update;

    if v_req.id is not null then
      v_dir := 'out';
      v_client := v_req.client_phone;
    elsif v_src_type = 1 then
      v_dir := 'in';
    elsif v_dst_type = 1 then
      v_dir := 'out';
    else
      -- звонок между сотрудниками — не клиентский
      return jsonb_build_object('status', 'ignored');
    end if;

    -- клиент и сделка
    if v_client is not null then
      perform pg_advisory_xact_lock(hashtextextended('contact_phone:' || v_client, 0));
    end if;
    if v_req.deal_id is not null then
      select d.id, d.number, d.contact_id into v_deal, v_deal_number, v_contact from public.deals d where d.id = v_req.deal_id;
    else
      v_contact := app.contact_by_phone(v_client);
      if v_contact is not null then
        select d.id, d.number into v_deal, v_deal_number
        from public.deals d
        where d.contact_id = v_contact and d.status = 'open' and d.archived_at is null
        order by d.updated_at desc
        limit 1;
      end if;
    end if;

    select coalesce(s.call_auto_deal, true) into v_auto from public.settings s where s.id;
    select coalesce(c.is_internal, false) into v_internal from public.contacts c where c.id = v_contact;
    if v_dir = 'in' and v_deal is null and v_client is not null and coalesce(v_auto, true) and not coalesce(v_internal, false)
       -- номер сотрудника или из списка «не заявки» — даже если такого клиента ещё нет
       and not (v_client = any (app.ignored_phone_set())) then
      if v_contact is null then
        insert into public.contacts (full_name, phone_e164, source_channel)
        values ('', v_client, 'phone')
        returning id into v_contact;
      end if;
      select x.deal_id, x.deal_number into v_deal, v_deal_number from app.call_create_deal(v_contact, v_ts) x;
      v_deal_created := true;
    end if;

    v_ext_emp := case when v_dir = 'out' then coalesce(v_req.employee_ext, v_short_src) end;
    insert into public.calls (
      external_id, direction, client_phone, client_number_raw, line_number, scheme_name, employee_id, employee_ext,
      contact_id, deal_id, deal_created, origin, started_at
    )
    values (
      v_ext, v_dir, v_client, left(p_ev ->> 'client_raw', 40), left(p_ev ->> 'line', 40), left(p_ev ->> 'scheme', 100),
      coalesce(v_req.user_id, app.employee_by_ext(v_ext_emp)), v_ext_emp,
      v_contact, v_deal, v_deal_created, case when v_req.id is not null then 'crm' else 'phone' end, v_ts
    )
    returning * into v_call;
    v_created := true;

    if v_req.id is not null then
      update public.call_requests set status = 'linked', call_id = v_call.id where id = v_req.id;
    end if;
  end if;

  -- ── ход звонка ──
  if v_event = 1 then
    -- у сотрудника звонит телефон (плечо входящего на внутренний номер)
    if v_call.status = 'active' and v_inner and v_dst_type = 2 and v_short_dst is not null and v_call.direction = 'in'
       and not v_short_dst = any (v_call.ringing_exts) then
      update public.calls set ringing_exts = ringing_exts || v_short_dst where id = v_call.id;
    end if;
  elsif v_event = 3 then
    if v_call.direction = 'in' and v_dst_type = 2 and v_short_dst is not null then
      -- на входящий ответил сотрудник
      update public.calls set
        employee_ext = coalesce(employee_ext, v_short_dst),
        employee_id = coalesce(employee_id, app.employee_by_ext(v_short_dst)),
        answered_at = coalesce(answered_at, v_ts),
        ringing_exts = '{}'
      where id = v_call.id;
    elsif v_call.direction = 'out' and v_dst_type = 1 then
      -- исходящий: клиент взял трубку
      update public.calls set answered_at = coalesce(answered_at, v_ts) where id = v_call.id;
    end if;
  elsif v_event in (2, 4) then
    if v_link is not null then
      update public.calls set
        record_link = coalesce(record_link, left(v_link, 2048)),
        recording_status = case when recording_status = 'none' then 'pending' else recording_status end,
        recording_next_attempt_at = case when recording_status = 'none' then now() else recording_next_attempt_at end
      where id = v_call.id;
    end if;
    if v_inner or v_event = 4 then
      if v_dst_type = 2 and v_short_dst is not null then
        update public.calls set ringing_exts = array_remove(ringing_exts, v_short_dst) where id = v_call.id;
      end if;
    elsif v_call.status = 'active' then
      -- завершение звонка целиком
      select c.answered_at, c.employee_ext into v_answered_at, v_ext_emp from public.calls c where c.id = v_call.id;
      v_answered_at := coalesce(v_answered_at, case when v_status = 'ANSWER' then (p_ev ->> 'answer_ts')::timestamptz end);
      v_result := case
        when v_call.direction = 'in' then
          case when v_status = 'ANSWER' and (v_answered_at is not null or v_ext_emp is not null) then 'answered' else 'missed' end
        when v_status = 'ANSWER' then 'answered'
        when v_status = 'BUSY' then 'busy'
        when v_status in ('CONGESTION', 'CHANUNAVAIL') then 'failed'
        else 'no_answer'
      end;
      update public.calls set
        status = 'ended',
        result = v_result,
        hangup_status = left(v_status, 20),
        ended_at = v_ts,
        answered_at = case when v_result = 'answered' then v_answered_at else answered_at end,
        talk_seconds = case when v_result = 'answered' and v_answered_at is not null
                            then least(86400, greatest(0, extract(epoch from v_ts - v_answered_at)::int)) else 0 end,
        ringing_exts = '{}'
      where id = v_call.id;

      -- пропущенный от клиента со сделкой у менеджера → задача «Перезвонить» (одна, пока не выполнена)
      if v_result = 'missed' and v_call.deal_id is not null then
        select d.owner_id into v_owner from public.deals d where d.id = v_call.deal_id and d.status = 'open';
        if v_owner is not null and not exists (
          select 1 from public.tasks t
          where t.deal_id = v_call.deal_id and t.kind = 'call' and t.status = 'open' and t.created_by is null
        ) then
          insert into public.tasks (deal_id, contact_id, assignee_id, kind, title, description, due_at)
          values (v_call.deal_id, v_call.contact_id, v_owner, 'call', 'Перезвонить: пропущенный звонок',
                  'Клиент звонил и не дозвонился.', now() + interval '15 minutes')
          returning id into v_task;
          update public.calls set followup_task_id = v_task where id = v_call.id;
        end if;
      end if;
    end if;
  end if;

  select c.* into v_call from public.calls c where c.id = v_call.id;
  return jsonb_build_object(
    'status', case when v_created then 'created' else 'updated' end,
    'call_id', v_call.id,
    'deal_id', v_call.deal_id,
    'deal_number', v_deal_number,
    'deal_created', v_deal_created,
    'ended', v_call.status = 'ended',
    'result', v_call.result,
    'recording_pending', v_call.recording_status = 'pending'
  );
end
$$;

select app.sync_internal_contacts();
