-- Контакты (клиенты). Не удаляются — архив или склейка (merged_into_id).

create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  full_name text not null default '' check (char_length(full_name) <= 120),
  phone_e164 text unique check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  phones_extra text[] not null default '{}' check (cardinality(phones_extra) <= 10),
  phones_raw text check (char_length(phones_raw) <= 200),
  -- имя клиента в мессенджере (WhatsApp, Telegram…); идентификаторы чатов — в contact_handles
  messenger_name text check (char_length(messenger_name) <= 120),
  email text check (char_length(email) <= 254),
  city text check (char_length(city) <= 80),
  address text check (char_length(address) <= 500),
  company_name text check (char_length(company_name) <= 160),
  is_company boolean not null default false,
  is_internal boolean not null default false,
  note text check (char_length(note) <= 2000),
  source_channel public.source_channel not null default 'manual',
  merged_into_id uuid references public.contacts (id),
  amo_id bigint unique,
  imported_at timestamptz,
  created_by uuid references public.profiles (id),
  version int not null default 1,
  archived_at timestamptz,
  archived_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index contacts_name_trgm on public.contacts using gin (full_name extensions.gin_trgm_ops);
create index contacts_phone_trgm on public.contacts using gin (phone_e164 extensions.gin_trgm_ops);
create index contacts_phones_extra_idx on public.contacts using gin (phones_extra);
create index contacts_created_idx on public.contacts (created_at desc);

create trigger contacts_touch before update on public.contacts
  for each row execute function app.tg_touch_updated_at();
create trigger contacts_version before update on public.contacts
  for each row execute function app.tg_bump_version();
create trigger contacts_no_delete before delete on public.contacts
  for each row execute function app.tg_no_delete();
create trigger contacts_audit after insert or update on public.contacts
  for each row execute function app.tg_audit();
