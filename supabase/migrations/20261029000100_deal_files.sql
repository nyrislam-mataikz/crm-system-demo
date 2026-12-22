-- Файлы сделки (фото, договоры, сметы) с обязательной подписью «что в файле» и номер договора.
-- Файлы лежат в приватном хранилище и открываются по подписанной ссылке на 2 минуты после проверки прав.
-- Удаление — мягкое (deleted_at): кто и когда убрал файл, видно в журнале.

-- ── Номер договора: шпаргалка для поиска удачной сделки ──
alter table public.deals add column contract_number text
  check (contract_number is null or char_length(btrim(contract_number)) between 1 and 60);
create index deals_contract_number_idx on public.deals (lower(contract_number)) where contract_number is not null;

-- поиск по доске, списку и общему поиску идёт через это представление: номер договора — в конец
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
  d.contract_number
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
) m on true;

-- смена номера договора — в ленте сделки, как и остальные поля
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
                                  'production_term_days', 'installation_required', 'production_due_on', 'contract_number'] loop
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

-- ── Файлы сделки ──
create table public.deal_files (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals (id) on delete restrict,
  storage_path text not null unique check (char_length(storage_path) between 1 and 300),
  mime text not null check (char_length(mime) between 1 and 100),
  size_bytes int not null check (size_bytes between 1 and 20971520),
  filename text check (char_length(filename) <= 200),
  note text not null check (char_length(btrim(note)) between 1 and 500),
  uploaded_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id),
  check ((deleted_at is null) = (deleted_by is null))
);

create index deal_files_deal_idx on public.deal_files (deal_id, created_at desc) where deleted_at is null;

-- что загружено, не меняется: путь, тип, размер, автор; удалённый файл не возвращается
create or replace function app.tg_deal_files_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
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

create trigger deal_files_guard before update on public.deal_files
  for each row execute function app.tg_deal_files_guard();
create trigger deal_files_touch before update on public.deal_files
  for each row execute function app.tg_touch_updated_at();
create trigger deal_files_version before update on public.deal_files
  for each row execute function app.tg_bump_version();
create trigger deal_files_no_delete before delete on public.deal_files
  for each row execute function app.tg_no_delete();
create trigger deal_files_audit after insert or update on public.deal_files
  for each row execute function app.tg_audit();

alter table public.deal_files enable row level security;
revoke all on public.deal_files from public, anon, authenticated, service_role;
grant select on public.deal_files to authenticated;
grant select, insert, update on public.deal_files to service_role;

create policy deal_files_select on public.deal_files for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager') and deleted_at is null);

-- ── Хранилище: приватное, без политик на storage.objects (как переписка и записи звонков) ──
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'deal-files', 'deal-files', false, 20971520,
  array[
    'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic',
    'video/mp4', 'video/3gpp', 'video/quicktime',
    'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr',
    'application/pdf', 'text/plain',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/octet-stream'
  ]
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
