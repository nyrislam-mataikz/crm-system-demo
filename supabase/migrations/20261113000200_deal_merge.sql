-- Объединение сделок по второму номеру (решение заказчика 13.11). Пример: написала мама, позже позвонил её сын — это две
-- заявки (часто у разных менеджеров: заявки раздаются по кругу), а заказ один.
--  • В сделке менеджер вписывает второй номер телефона.
--  • Номера нет в CRM — он становится вторым номером клиента этой сделки.
--  • Номер у другого клиента — клиенты объединяются (второй «вливается» в клиента сделки: его номер, переписка и звонки
--    теперь у этого клиента), а его открытые сделки — в эту сделку: заметки, задачи, файлы, переписка, звонки переезжают
--    сюда, объединённая сделка уходит в архив (в отчётах не считается) и переходит к ответственному этой сделки.
--    Прежний ответственный получает уведомление, а если сделку только что выдал круг — следующую заявку вне очереди.
--  • Чужую сделку менеджер подтверждает отдельно («сейчас назначена на …, точно объединить?» — в приложении).
--  • Сделку с оплатами, замером или дозаказами объединить нельзя: деньги и замер не переносим (это история).
--  • Можно объединять сколько угодно сделок: каждый следующий номер — ещё одна.
-- Новые сообщения и звонки со второго номера сами попадают в эту сделку: поиск клиента по номеру идёт через
-- contacts.phones_extra и contacts.merged_into_id (так уже работают входящие сообщения, звонки и заявки).

alter table public.deals add column merged_into_id uuid references public.deals (id);
alter table public.deals add constraint deals_merged_check
  check (merged_into_id is null or (archived_at is not null and merged_into_id <> id));
comment on column public.deals.merged_into_id is 'Сделку объединили с другой (по второму номеру клиента) — она в архиве, всё её — в той сделке.';
create index deals_merged_into_idx on public.deals (merged_into_id) where merged_into_id is not null;

alter table public.deal_events drop constraint deal_events_kind_check;
alter table public.deal_events add constraint deal_events_kind_check
  check (kind in ('created', 'fields_changed', 'owner_changed', 'archived', 'reopened', 'import_event', 'merged', 'merged_into', 'phone_added'));

-- Режим объединения (только внутри svc_merge_deal_phone): записи сделки и клиента переезжают к другой сделке и клиенту.
-- Остальное в них по-прежнему не меняется.
create or replace function app.is_merge() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(current_setting('app.merge_mode', true), '') = 'on'
$$;

-- при объединении меняется только привязка (сделка, клиент); всё остальное в строке — как было
create or replace function app.only_moved(p_new jsonb, p_old jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select (p_new - 'deal_id' - 'contact_id' - 'updated_at') = (p_old - 'deal_id' - 'contact_id' - 'updated_at')
$$;

create or replace function app.tg_notes_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.author_id is not null and new.author_name_snapshot is null then
      select p.full_name into new.author_name_snapshot from public.profiles p where p.id = new.author_id;
    end if;
    return new;
  end if;
  if app.is_merge() and app.only_moved(to_jsonb(new), to_jsonb(old)) then
    return new;
  end if;
  if old.kind <> 'note' then
    raise exception 'append_only' using errcode = 'P0001';
  end if;
  if new.deal_id is distinct from old.deal_id or new.contact_id is distinct from old.contact_id
     or new.author_id is distinct from old.author_id or new.kind <> old.kind or new.created_at <> old.created_at then
    raise exception 'append_only' using errcode = 'P0001';
  end if;
  if new.body <> old.body then
    new.edited_at := now();
  end if;
  return new;
end
$$;

create or replace function app.tg_chat_threads_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.channel_id <> old.channel_id or new.contact_id <> old.contact_id or new.chat_type <> old.chat_type
      or new.chat_id <> old.chat_id or new.created_at <> old.created_at)
     and not (app.is_merge() and app.only_moved(to_jsonb(new), to_jsonb(old))) then
    raise exception 'append_only' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end
$$;

create or replace function app.tg_deal_files_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if app.is_merge() and app.only_moved(to_jsonb(new), to_jsonb(old)) then
    return new;
  end if;
  if new.deal_id <> old.deal_id or new.storage_path <> old.storage_path or new.mime <> old.mime
     or new.size_bytes <> old.size_bytes or new.uploaded_by <> old.uploaded_by or new.created_at <> old.created_at
     or new.filename is distinct from old.filename then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  if old.deleted_at is not null then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create or replace function app.tg_deal_door_wishes_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if app.is_merge() and app.only_moved(to_jsonb(new), to_jsonb(old)) then
    return new;
  end if;
  if new.deal_id <> old.deal_id or new.created_by <> old.created_by or new.created_at <> old.created_at then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  if old.deleted_at is not null then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;

-- «Вам передали сделку» — не для сделки, которая уходит в архив (объединённую): о ней — своё уведомление
create or replace function app.tg_deals_owner_notify() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_actor uuid := app.actor_id();
  v_new_lead boolean;
  v_contact text;
begin
  if app.is_import() or new.owner_id is null or new.owner_id is not distinct from v_actor or new.archived_at is not null
     or (tg_op = 'UPDATE' and new.owner_id is not distinct from old.owner_id) then
    return null;
  end if;
  -- взял сам («Взять в работу») — не уведомляем; назначил робот — «новая заявка»; передал коллега — «передали»
  v_new_lead := v_actor is null;
  select nullif(c.full_name, '') into v_contact from public.contacts c where c.id = new.contact_id;
  perform app.notify(
    new.owner_id,
    case when v_new_lead then 'lead_assigned' else 'deal_reassigned' end,
    new.id,
    case when v_new_lead then format('Новая заявка: сделка №%s', new.number) else format('Вам передали сделку №%s', new.number) end,
    coalesce(v_contact, nullif(new.title, '')),
    format('/deals/%s', new.number),
    format('own:%s:%s:%s', new.id, new.owner_id, extract(epoch from now())::bigint)
  );
  return null;
end
$$;

-- Клиент по номеру (основной или дополнительный), с учётом уже объединённых клиентов.
create or replace function app.contact_by_phone(p_phone text) returns uuid
language plpgsql stable set search_path = '' as $$
declare
  v_id uuid;
  v_next uuid;
  v_hops int := 0;
begin
  select c.id into v_id
  from public.contacts c
  where c.phone_e164 = p_phone or p_phone = any (c.phones_extra)
  order by (c.merged_into_id is null) desc, (c.archived_at is null) desc, c.created_at
  limit 1;
  while v_id is not null and v_hops < 5 loop
    select c.merged_into_id into v_next from public.contacts c where c.id = v_id;
    exit when v_next is null;
    v_id := v_next;
    v_hops := v_hops + 1;
  end loop;
  return v_id;
end
$$;

-- ── Что будет, если вписать номер: для окна подтверждения ──
-- kind: new — номера нет в CRM; same — уже у этого клиента; internal — номер сотрудника или из исключений;
-- merge — номер другого клиента: его открытые сделки (с ответственным и тем, что мешает объединению) и число закрытых.
create or replace function public.svc_merge_preview(p_deal_id uuid, p_phone text) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_deal record;
  v_src uuid;
  v_contact record;
begin
  if p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  select d.id, d.contact_id, d.status, d.archived_at into v_deal from public.deals d where d.id = p_deal_id;
  if not found or v_deal.status <> 'open' or v_deal.archived_at is not null then
    raise exception 'guard:deal_closed' using errcode = 'P0001';
  end if;
  -- номер сотрудника или из списка «Не клиенты» — не номер клиента
  if p_phone = any (app.ignored_phone_set()) then
    return jsonb_build_object('kind', 'internal');
  end if;
  v_src := app.contact_by_phone(p_phone);
  if v_src is null then
    return jsonb_build_object('kind', 'new');
  end if;
  if v_src = v_deal.contact_id then
    return jsonb_build_object('kind', 'same');
  end if;
  select c.id, c.full_name, c.messenger_name, c.phone_e164, c.is_internal into v_contact from public.contacts c where c.id = v_src;
  if v_contact.is_internal then
    return jsonb_build_object('kind', 'internal');
  end if;
  return jsonb_build_object(
    'kind', 'merge',
    'contact', jsonb_build_object('id', v_contact.id, 'name', coalesce(nullif(v_contact.full_name, ''), v_contact.messenger_name, ''), 'phone', v_contact.phone_e164),
    'deals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id,
        'number', d.number,
        'title', d.title,
        'stage', s.name,
        'owner_id', d.owner_id,
        'owner_name', o.full_name,
        'blocked', case
          when exists (select 1 from public.deal_payments p where p.deal_id = d.id) then 'payments'
          when exists (select 1 from public.measurements m where m.deal_id = d.id and m.status <> 'cancelled') then 'measurement'
          when exists (select 1 from public.deal_extra_orders x where x.deal_id = d.id and x.deleted_at is null) then 'extra_orders'
        end
      ) order by d.number)
      from public.deals d
      join public.pipeline_stages s on s.id = d.stage_id
      left join public.profiles o on o.id = d.owner_id
      where d.contact_id = v_src and d.status = 'open' and d.archived_at is null
    ), '[]'::jsonb),
    'closed_count', (select count(*) from public.deals d where d.contact_id = v_src and (d.status <> 'open' or d.archived_at is not null))
  );
end
$$;
revoke all on function public.svc_merge_preview(uuid, text) from public, anon, authenticated;
grant execute on function public.svc_merge_preview(uuid, text) to service_role;

-- ── Вписать номер в сделку: добавить второй номер или объединить ──
-- p_expected — открытые сделки другого клиента, которые менеджер видел в окне подтверждения: если с тех пор что-то
-- поменялось (новая сделка, сменился ответственный) — отказ «guard:merge_changed», окно показывается заново.
create or replace function public.svc_merge_deal_phone(p_actor uuid, p_deal_id uuid, p_phone text, p_expected jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_deal record;
  v_src uuid;
  v_tc record;
  v_ids uuid[];
  v_actual jsonb;
  v_phones text[];
  s record;
  v_numbers bigint[] := '{}';
  v_actor_name text;
  v_owner_name text;
begin
  perform app.set_actor(p_actor);
  if p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'invalid' using errcode = '22023';
  end if;
  select d.* into v_deal from public.deals d where d.id = p_deal_id for update;
  if not found or v_deal.status <> 'open' or v_deal.archived_at is not null then
    raise exception 'guard:deal_closed' using errcode = 'P0001';
  end if;
  select c.* into v_tc from public.contacts c where c.id = v_deal.contact_id for update;
  -- два объединения одного номера одновременно — по очереди
  perform pg_advisory_xact_lock(hashtextextended('merge_phone:' || p_phone, 0));
  if p_phone = any (app.ignored_phone_set()) then
    raise exception 'guard:merge_internal' using errcode = 'P0001';
  end if;
  v_src := app.contact_by_phone(p_phone);

  if v_src = v_tc.id then
    raise exception 'guard:merge_same_client' using errcode = 'P0001';
  end if;

  -- ── номера нет в CRM: второй номер клиента ──
  if v_src is null then
    if v_tc.phone_e164 is null then
      update public.contacts set phone_e164 = p_phone where id = v_tc.id;
    else
      if cardinality(v_tc.phones_extra) >= 10 then
        raise exception 'guard:merge_too_many_phones' using errcode = 'P0001';
      end if;
      update public.contacts set phones_extra = array_append(phones_extra, p_phone) where id = v_tc.id;
    end if;
    insert into public.deal_events (deal_id, actor_id, actor_kind, kind, payload)
    values (p_deal_id, app.actor_id(), app.actor_kind(), 'phone_added', jsonb_build_object('phone', p_phone));
    return jsonb_build_object('kind', 'added', 'merged', '[]'::jsonb);
  end if;

  if (select c.is_internal from public.contacts c where c.id = v_src) then
    raise exception 'guard:merge_internal' using errcode = 'P0001';
  end if;

  -- ── номер другого клиента: сверить с тем, что видел менеджер ──
  select coalesce(array_agg(d.id order by d.id), '{}'),
         coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'owner_id', d.owner_id) order by d.id), '[]'::jsonb)
  into v_ids, v_actual
  from (select d.id, d.owner_id from public.deals d
        where d.contact_id = v_src and d.status = 'open' and d.archived_at is null
        order by d.id for update) d;
  if v_actual <> coalesce((select jsonb_agg(e order by e ->> 'id') from jsonb_array_elements(p_expected) e), '[]'::jsonb) then
    raise exception 'guard:merge_changed' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.deal_payments p where p.deal_id = any (v_ids)) then
    raise exception 'guard:merge_has_payments' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.measurements m where m.deal_id = any (v_ids) and m.status <> 'cancelled')
     or exists (select 1 from public.deal_extra_orders x where x.deal_id = any (v_ids) and x.deleted_at is null) then
    raise exception 'guard:merge_has_measurement' using errcode = 'P0001';
  end if;

  perform set_config('app.merge_mode', 'on', true);

  -- клиент: второй вливается в клиента сделки (поиск по номеру и по чату дальше ведёт сюда)
  update public.contacts set merged_into_id = v_tc.id where merged_into_id = v_src;
  update public.contacts set merged_into_id = v_tc.id where id = v_src;
  select array_agg(distinct p order by p) into v_phones
  from (
    select unnest(v_tc.phones_extra) p
    union select c.phone_e164 from public.contacts c where c.id = v_src
    union select unnest(c.phones_extra) from public.contacts c where c.id = v_src
    union select p_phone
  ) x
  where p is not null and p is distinct from v_tc.phone_e164;
  if cardinality(v_phones) > 10 then
    raise exception 'guard:merge_too_many_phones' using errcode = 'P0001';
  end if;
  update public.contacts set
    phones_extra = coalesce(v_phones, '{}'),
    full_name = case when full_name = '' then coalesce((select c.full_name from public.contacts c where c.id = v_src), '') else full_name end
  where id = v_tc.id;
  update public.contact_handles set contact_id = v_tc.id where contact_id = v_src;
  -- переписка клиента — у клиента сделки; чаты объединяемых сделок и чаты без сделки — в эту сделку
  update public.chat_threads
  set contact_id = v_tc.id,
      deal_id = case when deal_id is null or deal_id = any (v_ids) then p_deal_id else deal_id end
  where contact_id = v_src;
  update public.chat_threads set deal_id = p_deal_id where deal_id = any (v_ids);
  update public.calls
  set contact_id = case when contact_id = v_src then v_tc.id else contact_id end,
      deal_id = case when deal_id = any (v_ids) then p_deal_id else deal_id end
  where contact_id = v_src or deal_id = any (v_ids);
  update public.notes
  set contact_id = case when contact_id = v_src then v_tc.id else contact_id end,
      deal_id = case when deal_id = any (v_ids) then p_deal_id else deal_id end
  where contact_id = v_src or deal_id = any (v_ids);
  update public.deal_files set deal_id = p_deal_id where deal_id = any (v_ids);
  update public.deal_door_wishes set deal_id = p_deal_id where deal_id = any (v_ids);

  select nullif(p.full_name, '') into v_actor_name from public.profiles p where p.id = p_actor;
  select nullif(p.full_name, '') into v_owner_name from public.profiles p where p.id = v_deal.owner_id;

  for s in
    select d.id, d.number, d.owner_id, d.created_at, d.imported_at from public.deals d where d.id = any (v_ids) order by d.number
  loop
    v_numbers := v_numbers || s.number;
    -- задачи: открытые прежнего ответственного — ответственному этой сделки
    update public.tasks
    set deal_id = p_deal_id,
        contact_id = case when contact_id = v_src then v_tc.id else contact_id end,
        assignee_id = case when status = 'open' and assignee_id = s.owner_id and v_deal.owner_id is not null then v_deal.owner_id else assignee_id end
    where deal_id = s.id;
    update public.deals
    set owner_id = v_deal.owner_id, shared = false, archived_at = now(), archived_by = p_actor, merged_into_id = p_deal_id
    where id = s.id;
    delete from app.lead_queue where deal_id = s.id;
    insert into public.deal_events (deal_id, actor_id, actor_kind, kind, payload)
    values (s.id, app.actor_id(), app.actor_kind(), 'merged_into', jsonb_build_object('deal_id', p_deal_id, 'number', v_deal.number));

    if s.owner_id is not null and s.owner_id is distinct from v_deal.owner_id then
      -- прежнему ответственному: сделку забрали (саму её он больше не видит — без ссылки)
      if s.owner_id is distinct from p_actor then
        perform app.notify(s.owner_id, 'deal_merged', s.id,
          format('Вашу сделку №%s объединили со сделкой №%s', s.number, v_deal.number),
          format('Клиент тот же — теперь его ведёт %s. Объединил(а): %s.', coalesce(v_owner_name, 'другой сотрудник'), coalesce(v_actor_name, 'сотрудник')),
          null, format('merge:%s:%s', s.id, s.owner_id));
      end if;
      -- свежую заявку выдал круг — прежний ответственный получит следующую вне очереди (заявки — поровну)
      if s.imported_at is null and s.created_at > now() - interval '3 days' then
        update app.lead_rotation
        set last_assigned_at = least(last_assigned_at, (select min(r.last_assigned_at) from app.lead_rotation r) - interval '1 second')
        where profile_id = s.owner_id;
      end if;
    end if;
  end loop;

  insert into public.deal_events (deal_id, actor_id, actor_kind, kind, payload)
  values (p_deal_id, app.actor_id(), app.actor_kind(), 'merged', jsonb_build_object('phone', p_phone, 'numbers', to_jsonb(v_numbers)));

  -- руководитель объединил в чужую сделку — ответственному этой сделки
  if v_deal.owner_id is not null and v_deal.owner_id is distinct from p_actor and cardinality(v_numbers) > 0 then
    perform app.notify(v_deal.owner_id, 'deal_merged', p_deal_id,
      format('К вашей сделке №%s присоединили сделку №%s', v_deal.number, array_to_string(v_numbers, ', №')),
      format('Объединил(а): %s.', coalesce(v_actor_name, 'сотрудник')),
      format('/deals/%s', v_deal.number), format('merged:%s:%s', p_deal_id, extract(epoch from clock_timestamp())::bigint));
  end if;

  perform set_config('app.merge_mode', '', true);
  return jsonb_build_object('kind', 'merged', 'merged', to_jsonb(v_numbers));
end
$$;
revoke all on function public.svc_merge_deal_phone(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.svc_merge_deal_phone(uuid, uuid, text, jsonb) to service_role;
