-- Заметки и задачи.

create table public.notes (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid references public.deals (id) on delete restrict,
  contact_id uuid references public.contacts (id) on delete restrict,
  kind public.note_kind not null default 'note',
  body text not null check (char_length(body) between 1 and 10000),
  meta jsonb not null default '{}' check (jsonb_typeof(meta) = 'object'),
  author_id uuid references public.profiles (id),
  author_name_snapshot text check (char_length(author_name_snapshot) <= 120),
  edited_at timestamptz,
  archived_at timestamptz,
  amo_id bigint unique,
  created_at timestamptz not null default now(),
  check (deal_id is not null or contact_id is not null)
);

create index notes_deal_idx on public.notes (deal_id, created_at desc);
create index notes_contact_idx on public.notes (contact_id, created_at desc);

-- Автор фиксируется на момент записи; править можно только обычные заметки (не системные/импорт).
create or replace function app.tg_notes_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.author_id is not null and new.author_name_snapshot is null then
      select p.full_name into new.author_name_snapshot from public.profiles p where p.id = new.author_id;
    end if;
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

create trigger notes_guard before insert or update on public.notes
  for each row execute function app.tg_notes_guard();
create trigger notes_no_delete before delete on public.notes
  for each row execute function app.tg_no_delete();
create trigger notes_audit after update on public.notes
  for each row execute function app.tg_audit();

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid references public.deals (id) on delete restrict,
  contact_id uuid references public.contacts (id) on delete restrict,
  assignee_id uuid not null references public.profiles (id),
  kind public.task_kind not null default 'other',
  title text not null check (char_length(title) between 1 and 200),
  description text check (char_length(description) <= 2000),
  due_at timestamptz not null,
  status public.task_status not null default 'open',
  result text check (char_length(result) <= 2000),
  notify boolean not null default true,
  completed_at timestamptz,
  completed_by uuid references public.profiles (id),
  created_by uuid references public.profiles (id),
  amo_id bigint unique,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'open') = (completed_at is null))
);

create index tasks_assignee_idx on public.tasks (assignee_id, status, due_at);
create index tasks_deal_idx on public.tasks (deal_id);
create index tasks_open_due_idx on public.tasks (due_at) where status = 'open';

create trigger tasks_touch before update on public.tasks
  for each row execute function app.tg_touch_updated_at();
create trigger tasks_version before update on public.tasks
  for each row execute function app.tg_bump_version();
create trigger tasks_no_delete before delete on public.tasks
  for each row execute function app.tg_no_delete();
create trigger tasks_audit after insert or update on public.tasks
  for each row execute function app.tg_audit();
