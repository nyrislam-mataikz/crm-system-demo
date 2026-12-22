-- Серверные операции со звонками: одна функция = одна транзакция. SECURITY INVOKER, EXECUTE только у service_role.
-- События АТС Sipuni приходят по одному (начало звонка или плеча, ответ, завершение); повтор события отсекается ключом.

-- Клиент по номеру: основной или дополнительный телефон, склеенные карточки — к итоговой.
create or replace function app.contact_by_phone(p_phone text) returns uuid
language plpgsql stable set search_path = '' as $$
declare
  v_id uuid;
  v_merged uuid;
  v_hops int := 0;
begin
  if p_phone is null then
    return null;
  end if;
  select c.id into v_id
  from public.contacts c
  where c.phone_e164 = p_phone or p_phone = any (c.phones_extra)
  order by (c.archived_at is null) desc, c.created_at
  limit 1;
  while v_id is not null and v_hops < 5 loop
    select c.merged_into_id into v_merged from public.contacts c where c.id = v_id;
    exit when v_merged is null;
    v_id := v_merged;
    v_hops := v_hops + 1;
  end loop;
  return v_id;
end
$$;

-- Сотрудник по внутреннему номеру.
create or replace function app.employee_by_ext(p_ext text) returns uuid
language sql stable set search_path = '' as $$
  select p.id from public.profiles p where p.sipuni_ext = p_ext and p_ext is not null
$$;

-- Новая сделка со входящего звонка: этап «Новая заявка», без ответственного (её видят и берут все менеджеры).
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

-- ── Событие АТС ──
-- p_ev собирает и проверяет сервер (lib/sipuni/normalize.ts): call_id, event, ts, is_inner, src_type, dst_type,
-- short_src, short_dst, status, answer_ts, client_phone, client_raw, line, scheme, record_link, callback, dedupe_key, payload.
-- Результат: {status: created|updated|duplicate|ignored, call_id, deal_id, deal_number, deal_created, ended, result, recording_pending}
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
    if v_dir = 'in' and v_deal is null and v_client is not null and coalesce(v_auto, true) and not coalesce(v_internal, false) then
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

-- ── Звонок из CRM: заказ записывается до запроса в Sipuni ──
create or replace function public.svc_request_call(p_actor uuid, p_phone text, p_deal_id uuid) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_ext text;
  v_contact uuid;
  v_id uuid;
begin
  perform app.set_actor(p_actor);
  if p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  select p.sipuni_ext into v_ext from public.profiles p where p.id = p_actor and p.active;
  if v_ext is null then
    raise exception 'guard:no_sipuni_ext' using errcode = 'P0001';
  end if;
  if p_deal_id is not null then
    select d.contact_id into v_contact from public.deals d where d.id = p_deal_id and d.archived_at is null;
    if not found then
      raise exception 'not_found' using errcode = 'P0001';
    end if;
  end if;
  insert into public.call_requests (user_id, employee_ext, client_phone, deal_id, contact_id)
  values (p_actor, v_ext, p_phone, p_deal_id, coalesce(v_contact, app.contact_by_phone(p_phone)))
  returning id into v_id;
  return jsonb_build_object('request_id', v_id, 'ext', v_ext);
end
$$;

create or replace function public.svc_finish_call_request(p_id uuid, p_ok boolean, p_order_id text, p_error_code text) returns void
language plpgsql set search_path = '' as $$
begin
  update public.call_requests set
    order_id = coalesce(left(p_order_id, 64), order_id),
    status = case when p_ok then status else 'failed' end,
    error_code = case when p_ok then error_code else left(p_error_code, 64) end
  where id = p_id and status = 'requested';
end
$$;

-- ── Записи разговоров: аренда пачки на скачивание и итог ──
create or replace function public.svc_claim_call_recordings(p_ids uuid[], p_limit int, p_lease_s int)
returns table (call_id uuid, record_link text, attempts int, ended_at timestamptz)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
begin
  if p_limit < 1 or p_limit > 50 or p_lease_s < 10 or p_lease_s > 600 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  return query
  with picked as (
    select c.id
    from public.calls c
    where c.recording_status = 'pending'
      and c.record_link is not null
      and (p_ids is null or c.id = any (p_ids))
      and (c.recording_next_attempt_at is null or c.recording_next_attempt_at <= now())
      and (c.recording_locked_until is null or c.recording_locked_until < now())
    order by c.ended_at nulls last
    limit p_limit
    for update skip locked
  )
  update public.calls c set
    recording_locked_until = now() + make_interval(secs => p_lease_s),
    recording_attempts = c.recording_attempts + 1
  from picked
  where c.id = picked.id
  returning c.id, c.record_link, c.recording_attempts, c.ended_at;
end
$$;

-- Итог: stored | retry | too_large | rejected | failed. Запись появляется у АТС не сразу — повторы 1 мин … 6 ч, через 3 дня — expired.
create or replace function public.svc_set_call_recording_result(
  p_call_id uuid,
  p_result text,
  p_path text,
  p_mime text,
  p_size bigint,
  p_error text
) returns void
language plpgsql set search_path = '' as $$
declare
  v_call record;
  v_delay interval;
begin
  select c.id, c.recording_attempts, c.created_at into v_call from public.calls c where c.id = p_call_id and c.recording_status = 'pending' for update;
  if not found then
    return;
  end if;
  if p_result = 'stored' then
    update public.calls set recording_status = 'stored', recording_path = p_path, recording_mime = left(p_mime, 100),
      recording_size = p_size, recording_locked_until = null, recording_next_attempt_at = null, recording_error = null
    where id = p_call_id;
  elsif p_result = 'retry' then
    if v_call.created_at < now() - interval '3 days' then
      update public.calls set recording_status = 'expired', recording_locked_until = null, recording_next_attempt_at = null,
        recording_error = left(p_error, 100)
      where id = p_call_id;
    elsif v_call.recording_attempts >= 8 then
      update public.calls set recording_status = 'failed', recording_locked_until = null, recording_next_attempt_at = null,
        recording_error = left(p_error, 100)
      where id = p_call_id;
    else
      v_delay := case v_call.recording_attempts when 1 then interval '1 minute' when 2 then interval '5 minutes'
                   when 3 then interval '30 minutes' when 4 then interval '2 hours' else interval '6 hours' end;
      update public.calls set recording_locked_until = null, recording_next_attempt_at = now() + v_delay, recording_error = left(p_error, 100)
      where id = p_call_id;
    end if;
  elsif p_result in ('too_large', 'rejected', 'failed') then
    update public.calls set recording_status = p_result, recording_locked_until = null, recording_next_attempt_at = null,
      recording_size = coalesce(p_size, recording_size), recording_error = left(p_error, 100)
    where id = p_call_id;
  else
    raise exception 'invalid' using errcode = '22023';
  end if;
end
$$;

-- ── Зависшие звонки: АТС не прислала завершение (сбой связи) ──
-- Неотвеченный дольше p_ringing_s — пропущенный (входящий) или «не дозвонились»; разговор дольше p_talk_s — закрыт
-- как разговор без длительности. Помечаются hangup_status = 'STALE', чтобы было видно, что итог вычислен CRM.
create or replace function public.svc_close_stale_calls(p_ringing_s int, p_talk_s int) returns int
language plpgsql set search_path = '' as $$
declare
  v_count int;
begin
  perform set_config('app.actor_kind', 'cron', true);
  if p_ringing_s < 60 or p_talk_s < 600 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  update public.calls c set
    status = 'ended',
    result = case when c.answered_at is not null then 'answered' when c.direction = 'in' then 'missed' else 'no_answer' end,
    hangup_status = 'STALE',
    ended_at = now(),
    talk_seconds = case when c.answered_at is not null then null else 0 end,
    ringing_exts = '{}'
  where c.status = 'active'
    and ((c.answered_at is null and c.started_at < now() - make_interval(secs => p_ringing_s))
      or (c.answered_at is not null and c.answered_at < now() - make_interval(secs => p_talk_s)));
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- ── Внутренний номер сотрудника (руководитель) ──
create or replace function public.svc_set_sipuni_ext(p_actor uuid, p_user uuid, p_ext text) returns void
language plpgsql set search_path = '' as $$
begin
  perform app.set_actor(p_actor);
  if p_ext is not null and p_ext !~ '^[0-9]{2,6}$' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  if p_ext is not null and exists (select 1 from public.profiles p where p.sipuni_ext = p_ext and p.id <> p_user) then
    raise exception 'guard:ext_taken' using errcode = 'P0001';
  end if;
  update public.profiles set sipuni_ext = p_ext where id = p_user;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
end
$$;

-- ── Права: только сервер ──
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.svc_ingest_call_event(jsonb)',
    'public.svc_request_call(uuid, text, uuid)',
    'public.svc_finish_call_request(uuid, boolean, text, text)',
    'public.svc_claim_call_recordings(uuid[], int, int)',
    'public.svc_set_call_recording_result(uuid, text, text, text, bigint, text)',
    'public.svc_set_sipuni_ext(uuid, uuid, text)',
    'public.svc_close_stale_calls(int, int)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$$;
