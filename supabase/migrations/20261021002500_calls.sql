-- Звонки через телефонию Sipuni: журнал звонков, события АТС, заказы звонков из CRM, внутренние номера сотрудников.
-- Клиента узнаём по номеру телефона. Входящий с незнакомого номера — новая заявка (как в amoCRM), если включено.

-- Внутренний («короткий») номер сотрудника в Sipuni: по нему CRM знает, кто ответил, и на чей телефон звонить при наборе из CRM.
alter table public.profiles add column sipuni_ext text unique check (sipuni_ext ~ '^[0-9]{2,6}$');

-- Входящий звонок с незнакомого номера создаёт сделку «Новая заявка».
alter table public.settings add column call_auto_deal boolean not null default true;

-- ── Звонки ──
create table public.calls (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'sipuni' check (provider = 'sipuni'),
  external_id text not null unique check (external_id ~ '^[0-9A-Za-z._-]{1,64}$'), -- call_id АТС (один на звонок, и при переводе)
  direction text not null check (direction in ('in', 'out')),
  -- номер клиента в E.164; null — скрытый номер. Как прислала АТС — для разбора спорных случаев
  client_phone text check (client_phone ~ '^\+[1-9][0-9]{7,14}$'),
  client_number_raw text check (char_length(client_number_raw) <= 40),
  -- номер компании: на какой позвонил клиент
  line_number text check (char_length(line_number) <= 40),
  scheme_name text check (char_length(scheme_name) <= 100),
  -- кто разговаривал: ответил на входящий или звонил сам
  employee_id uuid references public.profiles (id),
  employee_ext text check (employee_ext ~ '^[0-9]{2,6}$'),
  -- у кого сейчас звонит телефон (для всплывающей карточки)
  ringing_exts text[] not null default '{}' check (cardinality(ringing_exts) <= 50),
  contact_id uuid references public.contacts (id) on delete restrict,
  deal_id uuid references public.deals (id) on delete restrict,
  deal_created boolean not null default false,
  origin text not null default 'phone' check (origin in ('phone', 'crm')), -- crm — набрал из CRM
  status text not null default 'active' check (status in ('active', 'ended')),
  -- answered — разговор; missed — пропущенный входящий; no_answer / busy / failed — исходящий не состоялся
  result text check (result in ('answered', 'missed', 'no_answer', 'busy', 'failed')),
  hangup_status text check (hangup_status ~ '^[A-Z_]{1,20}$'),
  started_at timestamptz not null,
  answered_at timestamptz,
  ended_at timestamptz,
  talk_seconds int check (talk_seconds between 0 and 86400),
  -- запись разговора: ссылка Sipuni → копия в приватном хранилище call-recordings
  record_link text check (char_length(record_link) <= 2048),
  recording_status text not null default 'none'
    check (recording_status in ('none', 'pending', 'stored', 'failed', 'too_large', 'rejected', 'expired')),
  recording_attempts int not null default 0,
  recording_next_attempt_at timestamptz,
  recording_locked_until timestamptz,
  recording_error text check (char_length(recording_error) <= 100),
  recording_path text check (recording_path ~ '^calls/[0-9]{4}/[0-9]{2}/[0-9a-f-]{36}\.(mp3|wav|ogg)$'),
  recording_mime text check (char_length(recording_mime) <= 100),
  recording_size bigint check (recording_size >= 0),
  -- задача «Перезвонить» по пропущенному
  followup_task_id uuid references public.tasks (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'ended') = (ended_at is not null)),
  check ((status = 'ended') = (result is not null))
);

create index calls_started_idx on public.calls (started_at desc, id desc);
create index calls_employee_idx on public.calls (employee_id, started_at desc);
create index calls_deal_idx on public.calls (deal_id, started_at desc);
create index calls_contact_idx on public.calls (contact_id, started_at desc);
create index calls_client_phone_idx on public.calls (client_phone, started_at desc);
create index calls_active_idx on public.calls (started_at) where status = 'active';
create index calls_recording_queue_idx on public.calls (recording_next_attempt_at) where recording_status = 'pending';

-- Звонок — запись журнала: менять можно ход звонка, запись разговора и привязку к сделке, но не «кто кому и когда звонил».
create or replace function app.tg_calls_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.provider <> old.provider or new.external_id <> old.external_id or new.direction <> old.direction
     or new.started_at <> old.started_at or new.created_at <> old.created_at
     or new.client_number_raw is distinct from old.client_number_raw
     or (old.status = 'ended' and (new.status <> 'ended' or new.result is distinct from old.result or new.ended_at is distinct from old.ended_at))
     or (old.recording_path is not null and new.recording_path is distinct from old.recording_path) then
    raise exception 'append_only' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end
$$;

create trigger calls_guard before update on public.calls
  for each row execute function app.tg_calls_guard();
create trigger calls_no_delete before delete on public.calls
  for each row execute function app.tg_no_delete();

-- ── События АТС: только добавление (повтор того же события отсекается ключом) ──
create table public.call_events (
  id bigint generated always as identity primary key,
  call_external_id text not null check (call_external_id ~ '^[0-9A-Za-z._-]{1,64}$'),
  event smallint not null check (event between 1 and 4),
  dedupe_key text not null unique check (dedupe_key ~ '^[0-9a-f]{32}$'),
  occurred_at timestamptz not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) < 8192),
  received_at timestamptz not null default now()
);

create index call_events_call_idx on public.call_events (call_external_id, id);

create trigger call_events_append_only before update or delete on public.call_events
  for each row execute function app.tg_append_only();
create trigger call_events_no_truncate before truncate on public.call_events
  for each statement execute function app.tg_append_only();

-- ── Звонки, заказанные из CRM (сначала звонит телефон менеджера, потом клиента) ──
create table public.call_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id),
  employee_ext text not null check (employee_ext ~ '^[0-9]{2,6}$'),
  client_phone text not null check (client_phone ~ '^\+[1-9][0-9]{7,14}$'),
  deal_id uuid references public.deals (id) on delete restrict,
  contact_id uuid references public.contacts (id) on delete restrict,
  status text not null default 'requested' check (status in ('requested', 'failed', 'linked')),
  order_id text check (char_length(order_id) <= 64),
  error_code text check (char_length(error_code) <= 64),
  call_id uuid references public.calls (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index call_requests_match_idx on public.call_requests (employee_ext, client_phone, created_at desc) where status = 'requested';
create index call_requests_user_idx on public.call_requests (user_id, created_at desc);

create trigger call_requests_touch before update on public.call_requests
  for each row execute function app.tg_touch_updated_at();
create trigger call_requests_no_delete before delete on public.call_requests
  for each row execute function app.tg_no_delete();
