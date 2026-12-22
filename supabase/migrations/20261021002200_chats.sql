-- Переписка с клиентами через Wazzup: каналы (номера WhatsApp, Telegram, Instagram…), идентификаторы клиента
-- в мессенджерах, чаты, сообщения, статусы доставки, прочтения, очередь сбоев.
-- Клиента узнаём по идентификатору чата (для WhatsApp — номер цифрами), затем по телефону (связывает клиентов из amoCRM).

-- ── Каналы Wazzup ──
create table public.chat_channels (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'wazzup' check (provider = 'wazzup'),
  external_id uuid not null unique, -- channelId в Wazzup
  transport text not null check (transport ~ '^[a-z]{2,20}$'), -- whatsapp, tgapi, telegram, instagram, vk, avito…
  plain_id text check (char_length(plain_id) <= 100), -- номер или имя аккаунта
  label text check (char_length(label) between 1 and 60), -- как канал называют в CRM
  state text not null check (state ~ '^[A-Za-z]{1,40}$'), -- active, disabled, qr, phoneUnavailable… (removed — канала больше нет)
  -- выключенный канал: CRM не создаёт по нему заявки и не отправляет с него
  enabled boolean not null default true,
  is_default_outbound boolean not null default false,
  last_synced_at timestamptz,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index chat_channels_one_default on public.chat_channels (is_default_outbound) where is_default_outbound;

create trigger chat_channels_touch before update on public.chat_channels
  for each row execute function app.tg_touch_updated_at();
create trigger chat_channels_version before update on public.chat_channels
  for each row execute function app.tg_bump_version();
create trigger chat_channels_no_delete before delete on public.chat_channels
  for each row execute function app.tg_no_delete();
create trigger chat_channels_audit after insert or update on public.chat_channels
  for each row execute function app.tg_audit();

-- Канал, с которого пришла заявка.
alter table public.deals
  add constraint deals_channel_id_fkey foreign key (channel_id) references public.chat_channels (id);

-- ── Идентификаторы клиента в мессенджерах (один клиент — несколько чатов) ──
create table public.contact_handles (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.contacts (id) on delete restrict,
  chat_type text not null check (chat_type in ('whatsapp', 'telegram', 'instagram', 'vk', 'avito', 'viber', 'max')),
  chat_id text not null check (char_length(chat_id) between 1 and 200),
  username text check (char_length(username) <= 100),
  created_at timestamptz not null default now(),
  unique (chat_type, chat_id),
  check (chat_type not in ('whatsapp', 'viber') or chat_id ~ '^[0-9]{6,20}$')
);

create index contact_handles_contact_idx on public.contact_handles (contact_id);

-- ── Чаты: один на (канал, мессенджер, собеседник) ──
create table public.chat_threads (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.chat_channels (id) on delete restrict,
  contact_id uuid not null references public.contacts (id) on delete restrict,
  chat_type text not null check (chat_type in ('whatsapp', 'telegram', 'instagram', 'vk', 'avito', 'viber', 'max')),
  chat_id text not null check (char_length(chat_id) between 1 and 200),
  -- текущая сделка чата (открытая); у сообщений — своя сделка на момент сообщения
  deal_id uuid references public.deals (id) on delete restrict,
  last_inbound_at timestamptz,
  -- момент, когда сервер получил последнее сообщение клиента: по нему — «непрочитано»
  last_inbound_received_at timestamptz,
  last_outbound_at timestamptz,
  last_message_at timestamptz not null,
  last_message_preview text check (char_length(last_message_preview) <= 200),
  last_message_direction text check (last_message_direction in ('in', 'out')),
  -- первое сообщение клиента без ответа (снимается любым ответом — из CRM или из приложения Wazzup)
  awaiting_reply_since timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (channel_id, chat_type, chat_id)
);

create index chat_threads_last_message_idx on public.chat_threads (last_message_at desc, id desc);
create index chat_threads_deal_idx on public.chat_threads (deal_id);
create index chat_threads_contact_idx on public.chat_threads (contact_id);
create index chat_threads_awaiting_idx on public.chat_threads (awaiting_reply_since) where awaiting_reply_since is not null;

create or replace function app.tg_chat_threads_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.channel_id <> old.channel_id or new.contact_id <> old.contact_id or new.chat_type <> old.chat_type
     or new.chat_id <> old.chat_id or new.created_at <> old.created_at then
    raise exception 'append_only' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end
$$;

create trigger chat_threads_guard before update on public.chat_threads
  for each row execute function app.tg_chat_threads_guard();
create trigger chat_threads_no_delete before delete on public.chat_threads
  for each row execute function app.tg_no_delete();

-- ── Сообщения ──
create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.chat_threads (id) on delete restrict,
  channel_id uuid not null references public.chat_channels (id) on delete restrict,
  contact_id uuid not null references public.contacts (id) on delete restrict,
  deal_id uuid references public.deals (id) on delete restrict,
  direction text not null check (direction in ('in', 'out')),
  -- customer — клиент; crm — отправлено из CRM; app_echo — сотрудник ответил из Wazzup (приложение, телефон)
  origin text not null check (origin in ('customer', 'crm', 'app_echo', 'system')),
  external_id uuid unique, -- messageId в Wazzup
  client_msg_id uuid,
  sender_id uuid references public.profiles (id),
  author_name text check (char_length(author_name) <= 150),
  type text not null check (type in ('text', 'image', 'audio', 'video', 'document', 'vcard', 'geo', 'missing_call',
                                     'template', 'system', 'unsupported', 'unknown')),
  body text check (char_length(body) <= 10000),
  quoted_external_id uuid,
  -- файл: исходная ссылка Wazzup → копия в приватном хранилище chat-media
  content_uri text check (char_length(content_uri) <= 2048),
  media_status text not null default 'none'
    check (media_status in ('none', 'pending', 'stored', 'failed', 'too_large', 'rejected', 'expired')),
  media_attempts int not null default 0,
  media_next_attempt_at timestamptz,
  media_locked_until timestamptz,
  media_error text check (char_length(media_error) <= 100),
  media_mime text check (char_length(media_mime) <= 100),
  media_size bigint check (media_size >= 0),
  media_filename text check (char_length(media_filename) <= 200),
  storage_path text check (storage_path ~ '^chat/[0-9a-f-]{36}/[0-9]{4}/[0-9]{2}/[0-9a-f-]{36}\.[a-z0-9]{1,5}$'),
  loc_lat numeric(9, 6) check (loc_lat between -90 and 90),
  loc_lng numeric(9, 6) check (loc_lng between -180 and 180),
  -- правка и удаление в мессенджере: исходный текст остаётся, новая версия — отдельно
  edited_body text check (char_length(edited_body) <= 10000),
  edited_at timestamptz,
  deleted_at timestamptz,
  -- статус доставки (только у исходящих)
  status text check (status in ('pending', 'accepted', 'sent', 'delivered', 'read', 'failed', 'unknown')),
  status_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  failed_at timestamptz,
  error_code text check (char_length(error_code) <= 64),
  error_text text check (char_length(error_text) <= 300),
  -- то же сообщение пришло эхом из Wazzup раньше, чем сервер записал отправку: показываем одну копию
  duplicate_of uuid references public.chat_messages (id),
  msg_timestamp timestamptz not null,
  raw jsonb check (pg_column_size(raw) < 32768),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (sender_id, client_msg_id),
  check ((direction = 'in' and origin in ('customer', 'system')) or (direction = 'out' and origin in ('crm', 'app_echo'))),
  check ((direction = 'out') = (status is not null)),
  check (origin <> 'crm' or (sender_id is not null and client_msg_id is not null)),
  check (external_id is not null or duplicate_of is not null or (origin = 'crm' and status in ('pending', 'failed', 'unknown')))
);

create index chat_messages_thread_idx on public.chat_messages (thread_id, msg_timestamp desc, id desc);
create index chat_messages_thread_updated_idx on public.chat_messages (thread_id, updated_at);
create index chat_messages_deal_idx on public.chat_messages (deal_id, msg_timestamp);
create index chat_messages_contact_idx on public.chat_messages (contact_id);
create index chat_messages_sender_idx on public.chat_messages (sender_id, created_at desc) where sender_id is not null;
create index chat_messages_media_queue_idx on public.chat_messages (media_next_attempt_at) where media_status = 'pending';

-- Сообщение — запись переписки: меняются только статус доставки, файл, правка/удаление в мессенджере.
create or replace function app.tg_chat_messages_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.thread_id <> old.thread_id or new.channel_id <> old.channel_id or new.contact_id <> old.contact_id
     or new.deal_id is distinct from old.deal_id or new.direction <> old.direction or new.origin <> old.origin
     or new.type <> old.type or new.body is distinct from old.body or new.sender_id is distinct from old.sender_id
     or new.client_msg_id is distinct from old.client_msg_id or new.author_name is distinct from old.author_name
     or new.msg_timestamp <> old.msg_timestamp or new.quoted_external_id is distinct from old.quoted_external_id
     or new.content_uri is distinct from old.content_uri or new.media_filename is distinct from old.media_filename
     or new.loc_lat is distinct from old.loc_lat or new.loc_lng is distinct from old.loc_lng
     or new.raw is distinct from old.raw or new.created_at <> old.created_at
     or (old.external_id is not null and new.external_id is distinct from old.external_id)
     or (old.duplicate_of is not null and new.duplicate_of is distinct from old.duplicate_of)
     or (old.deleted_at is not null and new.deleted_at is distinct from old.deleted_at)
     or (old.storage_path is not null and new.storage_path is distinct from old.storage_path) then
    raise exception 'append_only' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end
$$;

create trigger chat_messages_guard before update on public.chat_messages
  for each row execute function app.tg_chat_messages_guard();
create trigger chat_messages_no_delete before delete on public.chat_messages
  for each row execute function app.tg_no_delete();

-- ── Журнал статусов доставки: только добавление ──
-- Статус может прийти раньше, чем сервер записал messageId отправленного сообщения:
-- событие ждёт здесь и применяется при финализации отправки.
create table public.chat_status_events (
  id bigint generated always as identity primary key,
  external_id uuid not null,
  status text not null check (status in ('sent', 'delivered', 'read', 'failed')),
  occurred_at timestamptz not null,
  error_code text check (char_length(error_code) <= 64),
  error_text text check (char_length(error_text) <= 300),
  received_at timestamptz not null default now(),
  unique (external_id, status)
);

create trigger chat_status_events_append_only before update or delete on public.chat_status_events
  for each row execute function app.tg_append_only();
create trigger chat_status_events_no_truncate before truncate on public.chat_status_events
  for each statement execute function app.tg_append_only();

-- ── Прочитано: до какого момента сотрудник видел чат (часы базы) ──
create table public.chat_thread_reads (
  thread_id uuid not null references public.chat_threads (id) on delete restrict,
  user_id uuid not null references public.profiles (id) on delete restrict,
  last_read_at timestamptz not null,
  primary key (user_id, thread_id)
);

-- ── Очередь вебхуков, которые не удалось обработать (ничего не теряется) ──
create table public.chat_webhook_failures (
  id bigint generated always as identity primary key,
  change_sha256 text not null unique check (change_sha256 ~ '^[0-9a-f]{64}$'),
  kind text not null check (char_length(kind) between 1 and 64), -- messages, statuses, channelsUpdates…
  channel_external_id uuid,
  payload jsonb not null check (pg_column_size(payload) < 262144),
  reason text not null check (reason in ('processing_error', 'unknown_channel', 'schema_invalid', 'not_implemented')),
  error_code text check (char_length(error_code) <= 64),
  attempts int not null default 1,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (id),
  resolution text check (resolution in ('replayed', 'dismissed')),
  check ((resolved_at is null) = (resolution is null))
);

create index chat_webhook_failures_open_idx on public.chat_webhook_failures (last_seen_at desc) where resolved_at is null;

-- ── Список чатов для экрана «Чаты»: всё одной выборкой, «непрочитано» — для текущего сотрудника ──
create view public.chat_thread_list with (security_invoker = true) as
select
  t.id,
  t.channel_id,
  ch.label as channel_label,
  ch.transport as channel_transport,
  t.chat_type,
  t.chat_id,
  t.contact_id,
  c.full_name as contact_name,
  c.phone_e164 as contact_phone,
  c.messenger_name,
  h.username as contact_username,
  t.deal_id,
  d.number as deal_number,
  d.stage_id as deal_stage_id,
  d.status as deal_status,
  d.owner_id as deal_owner_id,
  o.full_name as deal_owner_name,
  t.last_inbound_at,
  t.last_outbound_at,
  t.last_message_at,
  t.last_message_preview,
  t.last_message_direction,
  t.awaiting_reply_since,
  r.last_read_at,
  (t.last_inbound_received_at is not null and (r.last_read_at is null or r.last_read_at < t.last_inbound_received_at)) as unread
from public.chat_threads t
join public.chat_channels ch on ch.id = t.channel_id
join public.contacts c on c.id = t.contact_id
left join public.contact_handles h on h.chat_type = t.chat_type and h.chat_id = t.chat_id
left join public.deals d on d.id = t.deal_id
left join public.profiles o on o.id = d.owner_id
left join public.chat_thread_reads r on r.thread_id = t.id and r.user_id = (select auth.uid());
