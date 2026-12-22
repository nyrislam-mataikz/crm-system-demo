-- Скрипты в переписке: заготовленные ответы (адрес шоурума, реквизиты, «как проехать», приветствие), которые менеджер
-- вставляет в поле сообщения одним нажатием и при желании правит перед отправкой. Общие для всех сотрудников:
-- добавляет любой менеджер или руководитель, правит и удаляет — автор или руководитель (проверка в приложении).
-- Удаление — мягкое (видно в журнале), запись — только сервером.

create table public.chat_templates (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 80),
  body text not null check (char_length(body) between 1 and 4000),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id),
  check ((deleted_at is null) = (deleted_by is null))
);

create index chat_templates_title_idx on public.chat_templates (lower(title)) where deleted_at is null;

-- автор и дата создания не меняются; удалённый скрипт не правится и не возвращается
create or replace function app.tg_chat_templates_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.created_by <> old.created_by or new.created_at <> old.created_at or old.deleted_at is not null then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create trigger chat_templates_guard before update on public.chat_templates
  for each row execute function app.tg_chat_templates_guard();
create trigger chat_templates_touch before update on public.chat_templates
  for each row execute function app.tg_touch_updated_at();
create trigger chat_templates_version before update on public.chat_templates
  for each row execute function app.tg_bump_version();
create trigger chat_templates_no_delete before delete on public.chat_templates
  for each row execute function app.tg_no_delete();
create trigger chat_templates_audit after insert or update on public.chat_templates
  for each row execute function app.tg_audit();

alter table public.chat_templates enable row level security;
revoke all on public.chat_templates from public, anon, authenticated, service_role;
grant select on public.chat_templates to authenticated;
grant select, insert, update on public.chat_templates to service_role;

create policy chat_templates_select on public.chat_templates for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager') and deleted_at is null);
