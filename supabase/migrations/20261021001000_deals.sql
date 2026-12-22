-- Сделки, история этапов и события сделки.
-- Номер сделки = «Номер CRM» на бланке: новые — с 1001, перенесённые из amoCRM — номер сделки amoCRM.

create sequence public.deal_number_seq start with 1001;

create table public.deals (
  id uuid primary key default gen_random_uuid(),
  number bigint not null unique default nextval('public.deal_number_seq'),
  title text not null default '' check (char_length(title) <= 160),
  contact_id uuid not null references public.contacts (id) on delete restrict,
  owner_id uuid references public.profiles (id) on delete restrict,
  pipeline_id uuid not null,
  stage_id uuid not null,
  status public.deal_status not null default 'open',
  amount numeric(14, 2) check (amount >= 0),
  currency char(3) not null default 'KZT' check (currency = 'KZT'),
  prepayment_percent numeric(5, 2) not null default app.default_prepayment_percent()
    check (prepayment_percent between 0 and 100),
  -- шапка бланка замера (данные заказа)
  city text check (char_length(city) <= 80),
  address text check (char_length(address) <= 500),
  address_lat numeric(9, 6) check (address_lat between -90 and 90),
  address_lng numeric(9, 6) check (address_lng between -180 and 180),
  doors_count int check (doors_count between 1 and 500),
  production_term_days int check (production_term_days between 1 and 365),
  production_started_on date,
  production_due_on date,
  installation_required boolean, -- null = ещё не решено
  -- откуда пришёл клиент (первое касание)
  source_channel public.source_channel not null default 'manual',
  channel_id uuid, -- канал (номер WhatsApp, Telegram…), с которого пришла заявка; внешний ключ добавит миграция чатов
  first_touch_at timestamptz,
  -- закрытие
  lost_reason_id uuid references public.lost_reasons (id),
  lost_comment text check (char_length(lost_comment) <= 1000),
  closed_at timestamptz,
  stage_changed_at timestamptz not null default now(),
  tags text[] not null default '{}' check (cardinality(tags) <= 30),
  custom jsonb not null default '{}' check (jsonb_typeof(custom) = 'object'),
  -- перенос из amoCRM
  amo_id bigint unique,
  amo_pipeline_id bigint,
  amo_status_id bigint,
  imported_at timestamptz,
  created_by uuid references public.profiles (id),
  version int not null default 1,
  archived_at timestamptz,
  archived_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (pipeline_id, stage_id) references public.pipeline_stages (pipeline_id, id),
  check ((status = 'open') = (closed_at is null)),
  check (status <> 'lost' or lost_reason_id is not null),
  check (amo_id is null or number = amo_id)
);

create index deals_board_idx on public.deals (stage_id, stage_changed_at desc) where status = 'open' and archived_at is null;
create index deals_owner_idx on public.deals (owner_id, status);
create index deals_contact_idx on public.deals (contact_id);
create index deals_created_idx on public.deals (created_at desc);
create index deals_closed_idx on public.deals (closed_at desc) where status <> 'open';
create index deals_title_trgm on public.deals using gin (title extensions.gin_trgm_ops);

create table public.deal_stage_history (
  id bigint generated always as identity primary key,
  deal_id uuid not null references public.deals (id) on delete restrict,
  from_stage_id uuid references public.pipeline_stages (id),
  to_stage_id uuid not null references public.pipeline_stages (id),
  changed_by uuid references public.profiles (id),
  actor_kind public.actor_kind not null,
  source text not null default 'user' check (source in ('user', 'system', 'import')),
  changed_at timestamptz not null default now(),
  amo_event_id bigint unique
);

create index deal_stage_history_deal_idx on public.deal_stage_history (deal_id, changed_at desc);

create trigger deal_stage_history_append_only before update or delete on public.deal_stage_history
  for each row execute function app.tg_append_only();

create table public.deal_events (
  id bigint generated always as identity primary key,
  deal_id uuid not null references public.deals (id) on delete restrict,
  occurred_at timestamptz not null default now(),
  actor_id uuid references public.profiles (id),
  actor_kind public.actor_kind not null,
  kind text not null check (kind in ('created', 'fields_changed', 'owner_changed', 'archived', 'reopened', 'import_event')),
  payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object'),
  amo_event_id bigint unique
);

create index deal_events_deal_idx on public.deal_events (deal_id, occurred_at desc);

create trigger deal_events_append_only before update or delete on public.deal_events
  for each row execute function app.tg_append_only();

-- ── Правила этапов ──
-- Статус сделки выводится из типа этапа; закрытие ставит closed_at; переход в защищённый этап
-- возможен только при выполненном условии (кроме импорта). Работает на ЛЮБОМ пути записи.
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
      end if;
    end if;
  end if;

  return new;
end
$$;

-- История этапов и события сделки (лента в карточке; в отличие от журнала, видны менеджерам).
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
                                  'production_term_days', 'installation_required', 'production_due_on'] loop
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

create trigger deals_stage before insert or update on public.deals
  for each row execute function app.tg_deals_stage();
create trigger deals_touch before update on public.deals
  for each row execute function app.tg_touch_updated_at();
create trigger deals_version before update on public.deals
  for each row execute function app.tg_bump_version();
create trigger deals_no_delete before delete on public.deals
  for each row execute function app.tg_no_delete();
create trigger deals_history after insert or update on public.deals
  for each row execute function app.tg_deals_history();
create trigger deals_audit after insert or update on public.deals
  for each row execute function app.tg_audit();

-- Этап с открытыми сделками нельзя убрать в архив.
create or replace function app.tg_pipeline_stages_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.is_system and (
       new.code is distinct from old.code
       or new.kind <> old.kind
       or new.is_system <> old.is_system
       or new.archived_at is not null
     ) then
    raise exception 'guard:system_stage' using errcode = 'P0001';
  end if;
  if new.archived_at is not null and old.archived_at is null
     and exists (select 1 from public.deals d where d.stage_id = old.id and d.status = 'open' and d.archived_at is null) then
    raise exception 'guard:stage_has_deals' using errcode = 'P0001';
  end if;
  return new;
end
$$;
