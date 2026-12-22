-- 29.11: сумма коммерческого предложения и «что заказал клиент».
--  • deals.offer_amount — сумма КП. Без неё сделку не перевести в «Коммерческое отправлено» (код этапа commercial):
--    менеджер вписывает сумму в окне при переносе, сумма видна на карточке доски.
--  • deals.order_summary — коротко, что заказал клиент («двери из шпона, 6 шт»). Видно на карточках доски «Цех».
--    Если не заполнено — на доске цеха подставляется сводка по бланку замера (или пожеланиям клиента).

alter table public.deals
  add column if not exists offer_amount numeric(14,2) check (offer_amount > 0),
  add column if not exists order_summary text check (order_summary is null or char_length(btrim(order_summary)) between 1 and 160);

-- ── перенос в «Коммерческое отправлено» — только с суммой КП ──
-- этап становится системным: на нём теперь правило, его нельзя убрать или перекодировать в настройках
update public.pipeline_stages s set is_system = true
from public.pipelines p
where p.id = s.pipeline_id and p.code = 'sales' and s.code = 'commercial' and not s.is_system;

create or replace function app.tg_deals_stage() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_kind public.stage_kind;
  v_code text;
  v_stage_changed boolean;
  v_net_paid numeric;
begin
  select s.kind, s.code into v_kind, v_code
  from public.pipeline_stages s
  where s.id = new.stage_id and s.pipeline_id = new.pipeline_id;

  if v_kind is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;

  v_stage_changed := tg_op = 'INSERT' or new.stage_id is distinct from old.stage_id;

  new.status := v_kind::text::public.deal_status;

  if new.status = 'open' then
    new.closed_at := null;
    new.lost_reason_id := null;
    new.lost_comment := null;
  elsif new.closed_at is null or (tg_op = 'UPDATE' and old.status = 'open') then
    new.closed_at := coalesce(case when app.is_import() then new.closed_at end, now());
  end if;

  if new.status = 'lost' and new.lost_reason_id is null then
    raise exception 'guard:lost_reason_required' using errcode = 'P0001';
  end if;

  if v_stage_changed then
    if tg_op = 'UPDATE' then
      new.stage_changed_at := now();
    end if;

    if not app.is_import() then
      if v_code = 'prepaid' then
        select coalesce(sum(p.amount), 0) into v_net_paid from public.deal_payments p where p.deal_id = new.id;
        if v_net_paid <= 0 then
          raise exception 'guard:prepayment_required' using errcode = 'P0001';
        end if;
      elsif v_code = 'measurement_scheduled' then
        if not exists (
          select 1 from public.measurements m where m.deal_id = new.id and m.status in ('scheduled', 'done')
        ) then
          raise exception 'guard:measurement_scheduled_required' using errcode = 'P0001';
        end if;
      elsif v_code = 'measured' then
        if not exists (select 1 from public.measurements m where m.deal_id = new.id and m.status = 'done') then
          raise exception 'guard:measurement_done_required' using errcode = 'P0001';
        end if;
      elsif v_code = 'commercial' then
        if new.offer_amount is null then
          raise exception 'guard:offer_amount_required' using errcode = 'P0001';
        end if;
      end if;
    end if;
  end if;

  return new;
end
$$;

-- ── история сделки: сумма КП и «что заказал» — как остальные поля ──
create or replace function app.tg_deals_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_changes jsonb := '{}'::jsonb;
  v_field text;
  v_source text;
begin
  v_source := case
    when app.is_import() then 'import'
    when coalesce(current_setting('app.stage_source', true), '') = 'system' then 'system'
    else 'user'
  end;

  if tg_op = 'INSERT' then
    if not app.is_import() then
      insert into public.deal_stage_history (deal_id, from_stage_id, to_stage_id, changed_by, actor_kind, source)
      values (new.id, null, new.stage_id, app.actor_id(), app.actor_kind(), v_source);
      insert into public.deal_events (deal_id, actor_id, actor_kind, kind, payload)
      values (new.id, app.actor_id(), app.actor_kind(), 'created', jsonb_build_object('source', new.source_channel));
    end if;
    return new;
  end if;

  if app.is_import() then
    return new;
  end if;

  if new.stage_id is distinct from old.stage_id then
    insert into public.deal_stage_history (deal_id, from_stage_id, to_stage_id, changed_by, actor_kind, source)
    values (new.id, old.stage_id, new.stage_id, app.actor_id(), app.actor_kind(), v_source);
  end if;

  if new.owner_id is distinct from old.owner_id then
    insert into public.deal_events (deal_id, actor_id, actor_kind, kind, payload)
    values (new.id, app.actor_id(), app.actor_kind(), 'owner_changed', jsonb_build_object('from', old.owner_id, 'to', new.owner_id));
  end if;

  if new.archived_at is not null and old.archived_at is null then
    insert into public.deal_events (deal_id, actor_id, actor_kind, kind) values (new.id, app.actor_id(), app.actor_kind(), 'archived');
  end if;

  if old.status <> 'open' and new.status = 'open' then
    insert into public.deal_events (deal_id, actor_id, actor_kind, kind) values (new.id, app.actor_id(), app.actor_kind(), 'reopened');
  end if;

  foreach v_field in array array['title', 'amount', 'prepayment_percent', 'city', 'address', 'doors_count',
                                  'production_term_days', 'installation_required', 'production_due_on', 'contract_number', 'comment',
                                  'offer_amount', 'order_summary'] loop
    if (to_jsonb(new) -> v_field) is distinct from (to_jsonb(old) -> v_field) then
      v_changes := v_changes || jsonb_build_object(v_field, jsonb_build_array(to_jsonb(old) -> v_field, to_jsonb(new) -> v_field));
    end if;
  end loop;
  if v_changes <> '{}'::jsonb then
    insert into public.deal_events (deal_id, actor_id, actor_kind, kind, payload)
    values (new.id, app.actor_id(), app.actor_kind(), 'fields_changed', v_changes);
  end if;

  return new;
end
$$;

-- ── доска: сумма КП, «что заказал» и сводка по дверям (только для воронки «Цех») ──
-- Новые столбцы — в конце (create or replace view не даёт менять порядок существующих).
-- order_doors: {"src": "measurement"|"wishes", "doors": N, "coatings": {"veneer": 3, ...}} — по последнему бланку замера
-- с дверями (выполненный важнее), иначе по пожеланиям клиента. Считается только у сделок цеха: остальным доскам не нужно.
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
  (d.shared and d.status = 'open' and d.archived_at is null and (select app.shared_pool_open())) as shared,
  -- оплаты, к которым не прикреплён чек (сторнированные не считаются) — метка «Нет чека» на карточке
  (
    select count(*)::int from public.deal_payments p
    where p.deal_id = d.id and p.needs_receipt
      and not exists (select 1 from public.deal_payments r where r.reverses_payment_id = p.id)
      and not exists (select 1 from public.deal_files df where df.payment_id = p.id and df.deleted_at is null)
  ) as receipts_missing,
  d.offer_amount,
  d.order_summary,
  case when d.pipeline_id = (select wp.id from public.pipelines wp where wp.code = 'workshop') then
    coalesce(
      (
        select jsonb_build_object(
                 'src', 'measurement',
                 'doors', jsonb_array_length(mm.doors),
                 'coatings', (
                   select coalesce(jsonb_object_agg(cc.k, cc.n), '{}'::jsonb)
                   from (
                     select co.value #>> '{}' as k, count(*) as n
                     from jsonb_array_elements(mm.doors) dd,
                          jsonb_array_elements(case jsonb_typeof(dd.value -> 'coatings') when 'array' then dd.value -> 'coatings' else '[]'::jsonb end) co
                     group by 1
                   ) cc
                 ))
        from public.measurements mm
        where mm.deal_id = d.id and mm.status <> 'cancelled'
          and jsonb_typeof(mm.doors) = 'array' and jsonb_array_length(mm.doors) > 0
        order by (mm.status = 'done') desc, mm.created_at desc
        limit 1
      ),
      (
        select jsonb_build_object(
                 'src', 'wishes',
                 'doors', sum(w.qty),
                 'coatings', (
                   select coalesce(jsonb_object_agg(cc.k, cc.n), '{}'::jsonb)
                   from (
                     select co.value #>> '{}' as k, sum(w2.qty) as n
                     from public.deal_door_wishes w2,
                          jsonb_array_elements(case jsonb_typeof(w2.spec -> 'coatings') when 'array' then w2.spec -> 'coatings' else '[]'::jsonb end) co
                     where w2.deal_id = d.id and w2.deleted_at is null
                     group by 1
                   ) cc
                 ))
        from public.deal_door_wishes w
        where w.deal_id = d.id and w.deleted_at is null
        having count(*) > 0
      )
    )
  end as order_doors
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
