-- Серверные операции над сделками и платежами: одна функция = одна транзакция.
-- SECURITY INVOKER + EXECUTE только у service_role: вызывает сервер ПОСЛЕ проверки прав в коде.
-- Каждая функция сама ставит автора (app.actor_id) для истории и журнала.

create or replace function app.set_actor(p_actor uuid) returns void
language sql set search_path = '' as $$
  select set_config('app.actor_id', coalesce(p_actor::text, ''), true),
         set_config('app.actor_kind', case when p_actor is null then 'system' else 'user' end, true);
$$;

-- Перевод сделки на этап по коду — только ВПЕРЁД по порядку этапов и только открытой сделки.
-- Возвращает true, если этап изменился. История пометится как «система».
create or replace function app.advance_deal_stage(p_deal_id uuid, p_code text) returns boolean
language plpgsql set search_path = '' as $$
declare
  v_deal record;
  v_cur_sort int;
  v_target record;
begin
  select d.id, d.pipeline_id, d.stage_id, d.status into v_deal from public.deals d where d.id = p_deal_id for update;
  if not found or v_deal.status <> 'open' then
    return false;
  end if;
  select s.sort into v_cur_sort from public.pipeline_stages s where s.id = v_deal.stage_id;
  select s.id, s.sort into v_target
  from public.pipeline_stages s
  where s.pipeline_id = v_deal.pipeline_id and s.code = p_code and s.archived_at is null;
  if not found or v_target.sort <= v_cur_sort then
    return false;
  end if;
  perform set_config('app.stage_source', 'system', true);
  update public.deals set stage_id = v_target.id where id = p_deal_id;
  perform set_config('app.stage_source', '', true);
  return true;
end
$$;

-- Новая сделка. Контакт: существующий по id, иначе по телефону, иначе создаётся новый.
create or replace function public.svc_create_deal(
  p_actor uuid,
  p_contact_id uuid,
  p_contact_name text,
  p_contact_phone text,
  p_title text,
  p_amount numeric,
  p_city text,
  p_address text,
  p_owner_id uuid,
  p_source public.source_channel,
  p_stage_code text default 'new'
) returns table (deal_id uuid, deal_number bigint, contact_id uuid)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_contact_id uuid := p_contact_id;
  v_pipeline_id uuid;
  v_stage_id uuid;
  v_deal_id uuid;
  v_number bigint;
begin
  perform app.set_actor(p_actor);

  if p_stage_code not in ('new', 'consult', 'awaiting_prepayment') then
    raise exception 'guard:invalid_stage' using errcode = 'P0001';
  end if;

  if v_contact_id is null and p_contact_phone is not null then
    -- один клиент на номер: блокировка от гонки двух одновременных созданий
    perform pg_advisory_xact_lock(hashtextextended('contact_phone:' || p_contact_phone, 0));
    select c.id into v_contact_id from public.contacts c
    where c.phone_e164 = p_contact_phone or p_contact_phone = any (c.phones_extra)
    order by c.created_at limit 1;
  end if;

  if v_contact_id is null then
    insert into public.contacts (full_name, phone_e164, city, address, source_channel, created_by)
    values (coalesce(p_contact_name, ''), p_contact_phone, p_city, p_address, p_source, p_actor)
    returning id into v_contact_id;
  elsif not exists (select 1 from public.contacts c where c.id = v_contact_id and c.archived_at is null) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  select p.id into v_pipeline_id from public.pipelines p where p.is_default and p.archived_at is null;
  select s.id into v_stage_id from public.pipeline_stages s where s.pipeline_id = v_pipeline_id and s.code = p_stage_code;

  insert into public.deals (title, contact_id, owner_id, pipeline_id, stage_id, amount, city, address, source_channel, created_by)
  values (coalesce(p_title, ''), v_contact_id, p_owner_id, v_pipeline_id, v_stage_id, p_amount, p_city, p_address, p_source, p_actor)
  returning id, number into v_deal_id, v_number;

  return query select v_deal_id, v_number, v_contact_id;
end
$$;

-- Внесение платежа. Первая предоплата: замер-наряд со сроком (дата оплаты + N дней) и этап «Предоплата получена».
create or replace function public.svc_record_payment(
  p_actor uuid,
  p_deal_id uuid,
  p_kind public.payment_kind,
  p_amount numeric,
  p_method public.payment_method,
  p_paid_on date,
  p_comment text,
  p_idempotency_key uuid
) returns table (payment_id uuid, measurement_id uuid, created boolean)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_deal record;
  v_payment_id uuid;
  v_measurement_id uuid;
  v_sla_days int;
begin
  perform app.set_actor(p_actor);

  if p_kind not in ('prepayment', 'balance') then
    raise exception 'guard:invalid_payment_kind' using errcode = 'P0001';
  end if;

  -- повтор той же отправки формы — вернуть уже созданную запись
  select p.id into v_payment_id from public.deal_payments p where p.idempotency_key = p_idempotency_key;
  if found then
    return query select v_payment_id, null::uuid, false;
    return;
  end if;

  select d.id, d.status, d.archived_at into v_deal from public.deals d where d.id = p_deal_id for update;
  if not found or v_deal.archived_at is not null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  insert into public.deal_payments (deal_id, kind, amount, method, paid_on, comment, idempotency_key, created_by)
  values (p_deal_id, p_kind, p_amount, p_method, p_paid_on, p_comment, p_idempotency_key, p_actor)
  returning id into v_payment_id;

  if p_kind = 'prepayment' and v_deal.status = 'open'
     and not exists (select 1 from public.measurements m where m.deal_id = p_deal_id and m.status in ('pending', 'scheduled', 'done')) then
    select s.measurement_sla_days into v_sla_days from public.settings s where s.id;
    insert into public.measurements (deal_id, status, due_on, trigger_payment_id, created_by)
    values (p_deal_id, 'pending', p_paid_on + coalesce(v_sla_days, 3), v_payment_id, p_actor)
    returning id into v_measurement_id;
    perform app.advance_deal_stage(p_deal_id, 'prepaid');
  end if;

  return query select v_payment_id, v_measurement_id, true;
end
$$;

-- Сторно платежа (только руководитель — проверяется в коде). Если оплат не осталось — «ожидающий» замер отменяется.
create or replace function public.svc_reverse_payment(
  p_actor uuid,
  p_payment_id uuid,
  p_reason text,
  p_idempotency_key uuid
) returns table (reversal_id uuid, measurement_cancelled boolean)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_orig record;
  v_reversal_id uuid;
  v_net numeric;
  v_cancelled boolean := false;
begin
  perform app.set_actor(p_actor);

  select p.id into v_reversal_id from public.deal_payments p where p.idempotency_key = p_idempotency_key;
  if found then
    return query select v_reversal_id, false;
    return;
  end if;

  select p.id, p.deal_id, p.kind, p.amount, p.method into v_orig from public.deal_payments p where p.id = p_payment_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  perform 1 from public.deals d where d.id = v_orig.deal_id for update;

  insert into public.deal_payments (deal_id, kind, amount, method, paid_on, comment, reverses_payment_id, idempotency_key, created_by)
  values (v_orig.deal_id, 'reversal', -v_orig.amount, v_orig.method, app.biz_today(), p_reason, v_orig.id, p_idempotency_key, p_actor)
  returning id into v_reversal_id;

  select coalesce(sum(p.amount), 0) into v_net from public.deal_payments p where p.deal_id = v_orig.deal_id;
  if v_net <= 0 then
    update public.measurements
    set status = 'cancelled', cancelled_at = now(), cancelled_by = p_actor, cancel_reason = 'Предоплата сторнирована'
    where deal_id = v_orig.deal_id and status = 'pending';
    v_cancelled := found;
  end if;

  return query select v_reversal_id, v_cancelled;
end
$$;

revoke all on function public.svc_create_deal(uuid, uuid, text, text, text, numeric, text, text, uuid, public.source_channel, text) from public, anon, authenticated;
revoke all on function public.svc_record_payment(uuid, uuid, public.payment_kind, numeric, public.payment_method, date, text, uuid) from public, anon, authenticated;
revoke all on function public.svc_reverse_payment(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.svc_create_deal(uuid, uuid, text, text, text, numeric, text, text, uuid, public.source_channel, text) to service_role;
grant execute on function public.svc_record_payment(uuid, uuid, public.payment_kind, numeric, public.payment_method, date, text, uuid) to service_role;
grant execute on function public.svc_reverse_payment(uuid, uuid, text, uuid) to service_role;
