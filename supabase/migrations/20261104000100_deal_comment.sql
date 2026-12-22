-- Комментарий (примечание) в шапке бланка сделки: что важно знать по заказу. Правка видна в истории сделки.
-- Заполняется из поля amoCRM «Комментарии» у перенесённых сделок.

alter table public.deals add column comment text
  check (comment is null or char_length(btrim(comment)) between 1 and 2000);

-- смена комментария — в ленте сделки, как и остальные поля шапки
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
                                  'production_term_days', 'installation_required', 'production_due_on', 'contract_number', 'comment'] loop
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

-- комментарии из amoCRM: как при переносе — без записей в ленте и журнале, дата изменения сделки не меняется
select set_config('app.import_mode', 'on', false);
alter table public.deals disable trigger deals_touch;
update public.deals
set comment = left(btrim(custom -> 'amo_cf' -> 'Комментарии' ->> 0), 2000)
where comment is null
  and jsonb_typeof(custom -> 'amo_cf' -> 'Комментарии') = 'array'
  and btrim(coalesce(custom -> 'amo_cf' -> 'Комментарии' ->> 0, '')) <> '';
alter table public.deals enable trigger deals_touch;
select set_config('app.import_mode', '', false);
