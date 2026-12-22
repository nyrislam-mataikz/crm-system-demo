-- Цифровой бланк замера (по бумажному бланку DEMO) и операции наряда: создать, назначить замерщика, сохранить бланк,
-- «Замер выполнен», отменить. Двери хранятся в самом замере одним документом: бланк правится целиком и после
-- выполнения замораживается вместе с замером (триггер app.tg_measurements_guard). Структуру каждой двери проверяет
-- база — на любом пути записи.

-- ── Проверка значений JSON ──
create or replace function app.j_text(v jsonb, p_max int) returns boolean
language sql immutable set search_path = '' as $$
  select v is null or jsonb_typeof(v) = 'null' or (jsonb_typeof(v) = 'string' and char_length(v #>> '{}') <= p_max)
$$;

create or replace function app.j_int(v jsonb, p_lo int, p_hi int) returns boolean
language sql immutable set search_path = '' as $$
  select v is null or jsonb_typeof(v) = 'null'
    or (jsonb_typeof(v) = 'number' and (v #>> '{}')::numeric = trunc((v #>> '{}')::numeric)
        and (v #>> '{}')::numeric between p_lo and p_hi)
$$;

create or replace function app.j_enum(v jsonb, p_allowed text[]) returns boolean
language sql immutable set search_path = '' as $$
  select v is null or jsonb_typeof(v) = 'null' or (jsonb_typeof(v) = 'string' and (v #>> '{}') = any (p_allowed))
$$;

create or replace function app.j_bool(v jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select v is null or jsonb_typeof(v) in ('null', 'boolean')
$$;

-- Двери бланка. Размеры — в миллиметрах. Открывание: петли слева/справа × внутрь («реверс») / наружу («простое»).
create or replace function app.valid_measurement_doors(p jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  d jsonb;
  k text;
  c jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 200 then
    return false;
  end if;
  for d in select value from jsonb_array_elements(p) loop
    if jsonb_typeof(d) <> 'object' then
      return false;
    end if;
    for k in select jsonb_object_keys(d) loop
      if k not in ('room', 'width_mm', 'height_mm', 'ceiling_mm', 'opening', 'transom', 'extension_mm', 'casing', 'hinges',
                   'handle', 'mechanism', 'thumbturn', 'cylinder', 'edge', 'edge_color', 'coatings', 'code', 'notes') then
        return false;
      end if;
    end loop;
    if not (
      app.j_text(d -> 'room', 80) and app.j_text(d -> 'code', 80) and app.j_text(d -> 'notes', 500)
      and app.j_int(d -> 'width_mm', 200, 4000) and app.j_int(d -> 'height_mm', 500, 5000)
      and app.j_int(d -> 'ceiling_mm', 1500, 10000) and app.j_int(d -> 'extension_mm', 1, 1000)
      and app.j_int(d -> 'hinges', 2, 4)
      and app.j_enum(d -> 'opening', array['left_in', 'right_in', 'left_out', 'right_out'])
      and app.j_enum(d -> 'transom', array['none', 'one_sided', 'two_sided'])
      and app.j_enum(d -> 'casing', array['none', 'one_side', 'both_sides'])
      and app.j_enum(d -> 'edge', array['aluminum', 'veneer'])
      and app.j_enum(d -> 'edge_color', array['black', 'gray', 'gold'])
      and app.j_bool(d -> 'handle') and app.j_bool(d -> 'mechanism') and app.j_bool(d -> 'thumbturn') and app.j_bool(d -> 'cylinder')
    ) then
      return false;
    end if;
    -- цвет — только у алюминиевой кромки
    if (d ->> 'edge_color') is not null and (d ->> 'edge') is distinct from 'aluminum' then
      return false;
    end if;
    c := d -> 'coatings';
    if c is not null and jsonb_typeof(c) <> 'null' then
      if jsonb_typeof(c) <> 'array' or jsonb_array_length(c) > 6
         or exists (select 1 from jsonb_array_elements(c) x
                    where jsonb_typeof(x) <> 'string' or (x #>> '{}') not in ('veneer', 'pvc', 'primer', 'paint', 'mirror', 'bamboo')) then
        return false;
      end if;
    end if;
  end loop;
  return true;
end
$$;

alter table public.measurements
  add column doors jsonb not null default '[]'::jsonb check (app.valid_measurement_doors(doors) and pg_column_size(doors) < 262144);

-- ── Создать замер вручную (например, до предоплаты) ──
create or replace function public.svc_create_measurement(p_actor uuid, p_deal_id uuid) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_deal record;
  v_id uuid;
begin
  perform app.set_actor(p_actor);
  select d.id, d.status, d.archived_at into v_deal from public.deals d where d.id = p_deal_id for update;
  if not found or v_deal.archived_at is not null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_deal.status <> 'open' then
    raise exception 'guard:deal_closed' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.measurements m where m.deal_id = p_deal_id and m.status in ('pending', 'scheduled')) then
    raise exception 'guard:measurement_exists' using errcode = 'P0001';
  end if;
  insert into public.measurements (deal_id, status, created_by) values (p_deal_id, 'pending', p_actor) returning id into v_id;
  return v_id;
end
$$;

-- ── Назначить (перенести) замер ──
-- Шапка бланка при первом назначении берётся из сделки и клиента. Дата визита позже срока — только с причиной.
create or replace function public.svc_schedule_measurement(
  p_actor uuid,
  p_measurement_id uuid,
  p_version int,
  p_measurer_id uuid,
  p_start timestamptz,
  p_duration_min int,
  p_instructions text,
  p_late_reason text
) returns int
language plpgsql set search_path = '' as $$
declare
  v_m record;
  v_deal record;
  v_late boolean;
  v_version int;
begin
  perform app.set_actor(p_actor);
  select m.* into v_m from public.measurements m where m.id = p_measurement_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_m.version <> p_version then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;
  if v_m.status not in ('pending', 'scheduled') then
    raise exception 'measurement_locked' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_measurer_id and p.role = 'measurer' and p.active) then
    raise exception 'guard:not_a_measurer' using errcode = 'P0001';
  end if;
  if p_start is null or p_start < now() - interval '1 day' or p_start > now() + interval '120 days' then
    raise exception 'guard:bad_schedule_time' using errcode = 'P0001';
  end if;
  v_late := v_m.due_on is not null and (p_start at time zone 'Asia/Almaty')::date > v_m.due_on;
  if v_late and coalesce(char_length(btrim(p_late_reason)), 0) < 5 then
    raise exception 'guard:late_reason_required' using errcode = 'P0001';
  end if;

  select d.id, d.number, d.city, d.address, d.address_lat, d.address_lng, d.doors_count, d.production_term_days,
         d.installation_required, c.full_name, c.phone_e164
  into v_deal
  from public.deals d join public.contacts c on c.id = d.contact_id
  where d.id = v_m.deal_id;
  if v_deal.phone_e164 is null then
    raise exception 'guard:measurement_no_phone' using errcode = 'P0001';
  end if;

  update public.measurements set
    status = 'scheduled',
    measurer_id = p_measurer_id,
    scheduled_start = p_start,
    duration_min = coalesce(p_duration_min, duration_min),
    instructions = nullif(btrim(left(p_instructions, 1000)), ''),
    scheduled_by = p_actor,
    schedule_version = schedule_version + 1,
    is_late_scheduled = v_late,
    late_reason = case when v_late then btrim(left(p_late_reason, 500)) else null end,
    -- шапка: при первом назначении — из сделки; потом её правят замерщик и менеджер
    deal_number = coalesce(deal_number, v_deal.number),
    customer_name = coalesce(customer_name, nullif(v_deal.full_name, ''), 'Клиент'),
    customer_phone = coalesce(customer_phone, v_deal.phone_e164),
    city = coalesce(city, v_deal.city),
    address = coalesce(address, v_deal.address),
    lat = coalesce(lat, v_deal.address_lat),
    lng = coalesce(lng, v_deal.address_lng),
    doors_count = coalesce(doors_count, v_deal.doors_count),
    production_term_days = coalesce(production_term_days, v_deal.production_term_days),
    installation_required = coalesce(installation_required, v_deal.installation_required)
  where id = v_m.id
  returning version into v_version;

  perform app.advance_deal_stage(v_m.deal_id, 'measurement_scheduled');
  return v_version;
end
$$;

-- ── Сохранить бланк: шапка + двери (целиком) ──
create or replace function public.svc_save_measurement_form(p_actor uuid, p_measurement_id uuid, p_version int, p_header jsonb, p_doors jsonb)
returns int
language plpgsql set search_path = '' as $$
declare
  v_m record;
  v_version int;
begin
  perform app.set_actor(p_actor);
  select m.id, m.status, m.version into v_m from public.measurements m where m.id = p_measurement_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_m.version <> p_version then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;
  if v_m.status not in ('pending', 'scheduled') then
    raise exception 'measurement_locked' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_header) <> 'object' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  update public.measurements set
    customer_name = case when p_header ? 'customer_name' then nullif(btrim(p_header ->> 'customer_name'), '') else customer_name end,
    customer_phone = case when p_header ? 'customer_phone' then nullif(p_header ->> 'customer_phone', '') else customer_phone end,
    city = case when p_header ? 'city' then nullif(btrim(p_header ->> 'city'), '') else city end,
    address = case when p_header ? 'address' then nullif(btrim(p_header ->> 'address'), '') else address end,
    form_date = case when p_header ? 'form_date' then (p_header ->> 'form_date')::date else form_date end,
    production_term_days = case when p_header ? 'production_term_days' then (p_header ->> 'production_term_days')::int else production_term_days end,
    installation_required = case when p_header ? 'installation_required' then (p_header ->> 'installation_required')::boolean else installation_required end,
    measurer_notes = case when p_header ? 'measurer_notes' then nullif(btrim(p_header ->> 'measurer_notes'), '') else measurer_notes end,
    doors = p_doors,
    -- количество дверей = строк бланка (если бланк заполняют по дверям)
    doors_count = case when jsonb_array_length(p_doors) > 0 then jsonb_array_length(p_doors)
                       when p_header ? 'doors_count' then (p_header ->> 'doors_count')::int else doors_count end
  where id = v_m.id
  returning version into v_version;
  return v_version;
end
$$;

-- ── «Замер выполнен» ──
-- Бланк замораживается; двери, срок, установка и адрес переходят в сделку; сделка — в «Замер выполнен».
create or replace function public.svc_complete_measurement(p_actor uuid, p_measurement_id uuid, p_version int) returns void
language plpgsql set search_path = '' as $$
declare
  v_m record;
  v_door jsonb;
  v_deal record;
begin
  perform app.set_actor(p_actor);
  select m.* into v_m from public.measurements m where m.id = p_measurement_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_m.version <> p_version then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;
  if v_m.status <> 'scheduled' then
    raise exception 'guard:invalid_transition' using errcode = 'P0001';
  end if;
  -- бланк: хотя бы одна дверь, у каждой — ширина, высота и открывание
  if jsonb_array_length(v_m.doors) = 0 then
    raise exception 'guard:doors_required' using errcode = 'P0001';
  end if;
  for v_door in select value from jsonb_array_elements(v_m.doors) loop
    if (v_door ->> 'width_mm') is null or (v_door ->> 'height_mm') is null or (v_door ->> 'opening') is null then
      raise exception 'guard:door_incomplete' using errcode = 'P0001';
    end if;
  end loop;
  if v_m.form_date is null or v_m.address is null or v_m.production_term_days is null or v_m.installation_required is null then
    raise exception 'guard:header_incomplete' using errcode = 'P0001';
  end if;

  update public.measurements set
    status = 'done',
    done_at = now(),
    done_by = p_actor,
    completed_late = due_on is not null and (now() at time zone 'Asia/Almaty')::date > due_on
  where id = v_m.id;

  select d.id, d.doors_count, d.production_term_days, d.installation_required, d.address, d.city into v_deal
  from public.deals d where d.id = v_m.deal_id for update;
  update public.deals set
    doors_count = v_m.doors_count,
    production_term_days = v_m.production_term_days,
    installation_required = v_m.installation_required,
    address = coalesce(v_m.address, address),
    city = coalesce(v_m.city, city)
  where id = v_m.deal_id
    and (doors_count, production_term_days, installation_required, address, city)
        is distinct from (v_m.doors_count, v_m.production_term_days, v_m.installation_required, coalesce(v_m.address, address), coalesce(v_m.city, city));

  insert into public.notes (deal_id, kind, body, author_id, meta)
  values (v_m.deal_id, 'system',
          format('Замер выполнен: %s %s, срок изготовления %s дн., установка — %s.', v_m.doors_count,
                 case when v_m.doors_count % 10 = 1 and v_m.doors_count % 100 <> 11 then 'дверь'
                      when v_m.doors_count % 10 between 2 and 4 and v_m.doors_count % 100 not between 12 and 14 then 'двери'
                      else 'дверей' end,
                 v_m.production_term_days, case when v_m.installation_required then 'есть' else 'нет' end),
          p_actor, jsonb_build_object('measurement_id', v_m.id));

  perform app.advance_deal_stage(v_m.deal_id, 'measured');
end
$$;

-- ── Отменить замер ──
create or replace function public.svc_cancel_measurement(p_actor uuid, p_measurement_id uuid, p_version int, p_reason text) returns void
language plpgsql set search_path = '' as $$
declare
  v_m record;
begin
  perform app.set_actor(p_actor);
  select m.id, m.status, m.version into v_m from public.measurements m where m.id = p_measurement_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_m.version <> p_version then
    raise exception 'version_conflict' using errcode = 'P0001';
  end if;
  if coalesce(char_length(btrim(p_reason)), 0) < 3 then
    raise exception 'guard:cancel_reason_required' using errcode = 'P0001';
  end if;
  update public.measurements set status = 'cancelled', cancelled_at = now(), cancelled_by = p_actor, cancel_reason = btrim(left(p_reason, 500))
  where id = v_m.id;
end
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.svc_create_measurement(uuid, uuid)',
    'public.svc_schedule_measurement(uuid, uuid, int, uuid, timestamptz, int, text, text)',
    'public.svc_save_measurement_form(uuid, uuid, int, jsonb, jsonb)',
    'public.svc_complete_measurement(uuid, uuid, int)',
    'public.svc_cancel_measurement(uuid, uuid, int, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$$;
