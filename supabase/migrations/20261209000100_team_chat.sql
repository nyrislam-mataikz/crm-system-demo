-- Внутренний чат команды (09.12): личные переписки сотрудников и группы (создаёт руководитель), фото, видео, файлы,
-- голосовые, задачи из чата — одному, группе общей задачей (выполнил один — закрыта у всех) или каждому своей.
-- Задачи из чата — обычные задачи CRM (раздел «Задачи», напоминания), связаны с чатом через tasks.team_task_id.
-- Видит чат только участник; руководитель (с MFA) — ещё все группы. Личные переписки — только двое.
-- Пишет только сервер (svc_*), клиенту — чтение через RLS. Тест — sql-tests/036_team_chat.sql.

-- ── Чаты ──
create table public.team_chats (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('direct', 'group')),
  -- название — только у группы; у личного чата его показывают по собеседнику
  title text check (char_length(title) between 1 and 80),
  -- «меньший id:больший id» — один личный чат на пару
  direct_key text unique,
  created_by uuid references public.profiles (id),
  archived_at timestamptz,
  last_message_at timestamptz,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'direct') = (direct_key is not null)),
  check ((kind = 'group') = (title is not null)),
  check (kind = 'group' or archived_at is null)
);
create index team_chats_last_idx on public.team_chats (last_message_at desc nulls last);

create trigger team_chats_touch before update on public.team_chats
  for each row execute function app.tg_touch_updated_at();
create trigger team_chats_version before update on public.team_chats
  for each row execute function app.tg_bump_version();
create trigger team_chats_no_delete before delete on public.team_chats
  for each row execute function app.tg_no_delete();

-- ── Участники: убранный из группы — left_at (история остаётся, читать больше не может) ──
create table public.team_chat_members (
  chat_id uuid not null references public.team_chats (id),
  profile_id uuid not null references public.profiles (id),
  added_by uuid references public.profiles (id),
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  -- прочитано до сообщения с этим номером включительно
  last_read_seq bigint not null default 0,
  primary key (chat_id, profile_id)
);
create index team_chat_members_profile_idx on public.team_chat_members (profile_id) where left_at is null;

create trigger team_chat_members_no_delete before delete on public.team_chat_members
  for each row execute function app.tg_no_delete();

-- ── Задача из чата: одна постановка → задачи CRM исполнителям ──
-- single — одному; shared — общая на нескольких (выполнил один — закрыта у всех); each — каждому своя
create table public.team_tasks (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.team_chats (id),
  mode text not null check (mode in ('single', 'shared', 'each')),
  title text not null check (char_length(title) between 1 and 200),
  description text check (char_length(description) <= 2000),
  due_at timestamptz not null,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);
create index team_tasks_chat_idx on public.team_tasks (chat_id);

create trigger team_tasks_no_delete before delete on public.team_tasks
  for each row execute function app.tg_no_delete();

alter table public.tasks add column team_task_id uuid references public.team_tasks (id);
create index tasks_team_task_idx on public.tasks (team_task_id) where team_task_id is not null;
comment on column public.tasks.team_task_id is 'Задача поставлена во внутреннем чате (team_tasks).';

-- ── Сообщения ──
create table public.team_messages (
  id uuid primary key default gen_random_uuid(),
  -- сквозной номер: порядок сообщений и отметка «прочитано до»
  seq bigint generated always as identity unique,
  chat_id uuid not null references public.team_chats (id),
  -- null — системное («группа создана», «добавлен …»)
  author_id uuid references public.profiles (id),
  kind text not null check (kind in ('text', 'media', 'task', 'system')),
  body text check (char_length(body) <= 4000),
  -- повтор отправки после сбоя связи не создаёт дубль
  client_msg_id uuid,
  media_kind text check (media_kind in ('image', 'video', 'audio', 'document')),
  media_path text check (char_length(media_path) <= 300),
  media_mime text check (char_length(media_mime) <= 120),
  media_size bigint check (media_size between 1 and 41943040),
  media_name text check (char_length(media_name) <= 200),
  -- stored — в хранилище; expired — удалён по сроку хранения; deleted — сообщение удалено автором
  media_status text check (media_status in ('stored', 'expired', 'deleted')),
  team_task_id uuid references public.team_tasks (id),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (author_id, client_msg_id),
  check ((kind = 'media') = (media_kind is not null)),
  check (media_kind is null or (media_path is not null and media_mime is not null and media_size is not null and media_status is not null)),
  check ((kind = 'task') = (team_task_id is not null)),
  check ((kind = 'system') = (author_id is null)),
  check (kind <> 'text' or deleted_at is not null or char_length(body) >= 1)
);
create index team_messages_chat_idx on public.team_messages (chat_id, seq desc);
create index team_messages_media_idx on public.team_messages (created_at) where media_status = 'stored';

create trigger team_messages_no_delete before delete on public.team_messages
  for each row execute function app.tg_no_delete();

-- Сообщение не переписывается: можно только удалить (текст стирается) и отметить файл удалённым / истёкшим.
create or replace function app.tg_team_messages_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.id <> old.id or new.seq <> old.seq or new.chat_id <> old.chat_id or new.author_id is distinct from old.author_id
     or new.kind <> old.kind or new.client_msg_id is distinct from old.client_msg_id
     or new.media_kind is distinct from old.media_kind or new.media_path is distinct from old.media_path
     or new.media_mime is distinct from old.media_mime or new.media_size is distinct from old.media_size
     or new.media_name is distinct from old.media_name or new.team_task_id is distinct from old.team_task_id
     or new.created_at <> old.created_at then
    raise exception 'guard:team_message_immutable' using errcode = 'P0001';
  end if;
  if old.deleted_at is not null and new.deleted_at is distinct from old.deleted_at then
    raise exception 'guard:team_message_immutable' using errcode = 'P0001';
  end if;
  if new.body is distinct from old.body and not (new.deleted_at is not null and new.body is null) then
    raise exception 'guard:team_message_immutable' using errcode = 'P0001';
  end if;
  if new.media_status is distinct from old.media_status and not (old.media_status = 'stored' and new.media_status in ('expired', 'deleted')) then
    raise exception 'guard:team_message_immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger team_messages_guard before update on public.team_messages
  for each row execute function app.tg_team_messages_guard();

-- ── Права: видит участник; руководитель — все группы ──
create or replace function app.team_chat_visible(p_chat uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case (select app.effective_role())
           when 'admin' then exists (
             select 1 from public.team_chats c
             where c.id = p_chat
               and (c.kind = 'group'
                    or exists (select 1 from public.team_chat_members m where m.chat_id = c.id and m.profile_id = (select auth.uid()) and m.left_at is null))
           )
           when 'manager' then exists (select 1 from public.team_chat_members m where m.chat_id = p_chat and m.profile_id = (select auth.uid()) and m.left_at is null)
           when 'measurer' then exists (select 1 from public.team_chat_members m where m.chat_id = p_chat and m.profile_id = (select auth.uid()) and m.left_at is null)
           else false
         end
$$;
revoke all on function app.team_chat_visible(uuid) from public;
grant execute on function app.team_chat_visible(uuid) to authenticated, service_role;

do $$
declare
  t text;
begin
  foreach t in array array['team_chats', 'team_chat_members', 'team_tasks', 'team_messages'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end
$$;
grant select, insert, update on public.team_chats, public.team_chat_members, public.team_messages to service_role;
-- постановка задачи не меняется (меняются сами задачи CRM)
grant select, insert on public.team_tasks to service_role;

create policy team_chats_select on public.team_chats for select to authenticated using (app.team_chat_visible(id));
create policy team_chat_members_select on public.team_chat_members for select to authenticated using (app.team_chat_visible(chat_id));
create policy team_tasks_select on public.team_tasks for select to authenticated using (app.team_chat_visible(chat_id));
create policy team_messages_select on public.team_messages for select to authenticated using (app.team_chat_visible(chat_id));

-- Сотрудники: имена и роли коллег видит любой активный сотрудник (замерщику — для чата; раньше только себя).
-- Колонки те же (grant select (…) на profiles), телефон и почта коллег по-прежнему закрыты.
drop policy profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select app.effective_role()) is not null);

-- Задачи: + задачи из чата, который я вижу (постановщик видит, кто выполнил)
drop policy tasks_select on public.tasks;
create policy tasks_select on public.tasks for select to authenticated
  using (
    (select app.sees_all_deals())
    or (assignee_id = (select auth.uid()) and (select app.effective_role()) is not null)
    or ((select app.effective_role()) = 'manager' and deal_id is not null and exists (select 1 from public.deals d where d.id = tasks.deal_id))
    or (team_task_id is not null and exists (select 1 from public.team_tasks tt where tt.id = tasks.team_task_id))
  );

-- ── Хранилище файлов чата: приватное, без политик на storage.objects (ссылки выдаёт сервер после проверки прав) ──
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'team-media', 'team-media', false, 41943040,
  array[
    'image/jpeg', 'image/png', 'image/webp', 'image/gif',
    'video/mp4', 'video/3gpp',
    'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr',
    'application/pdf', 'text/plain',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ]
)
on conflict (id) do nothing;

-- ── Общая задача: выполнил (отменил, вернул) один — так же у всех; постановщику — «выполнено» в колокольчик ──
create or replace function app.tg_tasks_team_status() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_tt public.team_tasks;
begin
  if new.team_task_id is null or new.status = old.status then
    return null;
  end if;
  select * into v_tt from public.team_tasks where id = new.team_task_id;
  -- соседние задачи меняются этим же триггером: их собственный запуск (глубина 2) ничего не делает
  if pg_trigger_depth() = 1 and v_tt.mode = 'shared' then
    update public.tasks t
       set status = new.status, completed_at = new.completed_at, completed_by = new.completed_by
     where t.team_task_id = new.team_task_id and t.id <> new.id and t.status <> new.status;
  end if;
  if pg_trigger_depth() = 1 and new.status = 'done' and new.completed_by is distinct from v_tt.created_by then
    insert into public.notifications (user_id, kind, task_id, title, body, link, dedupe_key)
    select v_tt.created_by, 'team_task_done', new.id,
           left(format('Выполнено: %s', v_tt.title), 200),
           left(coalesce((select full_name from public.profiles where id = new.completed_by), 'Сотрудник'), 1000),
           format('/team?c=%s', v_tt.chat_id),
           format('ttd:%s:%s', new.id, extract(epoch from new.completed_at)::bigint)
    where exists (select 1 from public.profiles p where p.id = v_tt.created_by and p.active)
    on conflict (dedupe_key) do nothing;
  end if;
  return null;
end
$$;
create trigger tasks_team_status after update of status on public.tasks
  for each row execute function app.tg_tasks_team_status();

-- ── Сервер ──

-- Активный сотрудник, который пишет (иначе guard). Возвращает роль.
create or replace function app.team_actor(p_actor uuid) returns public.user_role
language plpgsql stable set search_path = '' as $$
declare
  v_role public.user_role;
begin
  select role into v_role from public.profiles where id = p_actor and active;
  if v_role is null then
    raise exception 'guard:team_actor' using errcode = 'P0001';
  end if;
  return v_role;
end
$$;
revoke all on function app.team_actor(uuid) from public;
grant execute on function app.team_actor(uuid) to service_role;

-- Может ли сотрудник писать в чат: участник; руководитель — в любую группу. Архивная группа — только чтение.
create or replace function app.team_can_post(p_actor uuid, p_role public.user_role, p_chat uuid) returns public.team_chats
language plpgsql stable set search_path = '' as $$
declare
  v_chat public.team_chats;
begin
  select * into v_chat from public.team_chats where id = p_chat;
  if v_chat.id is null then
    raise exception 'guard:team_chat_missing' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.team_chat_members m where m.chat_id = p_chat and m.profile_id = p_actor and m.left_at is null)
     and not (p_role = 'admin' and v_chat.kind = 'group') then
    raise exception 'guard:team_chat_missing' using errcode = 'P0001';
  end if;
  if v_chat.archived_at is not null then
    raise exception 'guard:team_chat_archived' using errcode = 'P0001';
  end if;
  if v_chat.kind = 'direct' and exists (
    select 1 from public.team_chat_members m join public.profiles p on p.id = m.profile_id
    where m.chat_id = p_chat and m.profile_id <> p_actor and not p.active
  ) then
    raise exception 'guard:team_peer_inactive' using errcode = 'P0001';
  end if;
  return v_chat;
end
$$;
revoke all on function app.team_can_post(uuid, public.user_role, uuid) from public;
grant execute on function app.team_can_post(uuid, public.user_role, uuid) to service_role;

-- Новое сообщение: чат поднимается вверх списка, своё сообщение автору прочитано.
create or replace function app.team_after_post(p_actor uuid, p_chat uuid, p_seq bigint) returns void
language sql set search_path = '' as $$
  update public.team_chats set last_message_at = now() where id = p_chat;
  update public.team_chat_members set last_read_seq = greatest(last_read_seq, p_seq)
   where chat_id = p_chat and profile_id = p_actor and left_at is null;
$$;
revoke all on function app.team_after_post(uuid, uuid, bigint) from public;
grant execute on function app.team_after_post(uuid, uuid, bigint) to service_role;

create or replace function app.team_system_message(p_chat uuid, p_body text) returns void
language sql set search_path = '' as $$
  insert into public.team_messages (chat_id, author_id, kind, body) values (p_chat, null, 'system', left(p_body, 4000));
  update public.team_chats set last_message_at = now() where id = p_chat;
$$;
revoke all on function app.team_system_message(uuid, text) from public;
grant execute on function app.team_system_message(uuid, text) to service_role;

-- Личный чат с коллегой: один на пару, создаётся при первом открытии.
create or replace function public.svc_team_open_direct(p_actor uuid, p_other uuid) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_key text;
  v_id uuid;
begin
  perform app.team_actor(p_actor);
  if p_other = p_actor then
    raise exception 'guard:team_self' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profiles where id = p_other and active) then
    raise exception 'guard:team_peer_inactive' using errcode = 'P0001';
  end if;
  v_key := least(p_actor, p_other)::text || ':' || greatest(p_actor, p_other)::text;
  insert into public.team_chats (kind, direct_key, created_by) values ('direct', v_key, p_actor)
  on conflict (direct_key) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.team_chats where direct_key = v_key;
  end if;
  insert into public.team_chat_members (chat_id, profile_id, added_by)
  values (v_id, p_actor, p_actor), (v_id, p_other, p_actor)
  on conflict (chat_id, profile_id) do nothing;
  return v_id;
end
$$;

-- Группа: создаёт только руководитель; он сам — участник.
create or replace function public.svc_team_create_group(p_actor uuid, p_title text, p_members uuid[]) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_title text := btrim(coalesce(p_title, ''));
  v_members uuid[];
  v_id uuid;
begin
  perform set_config('app.actor_id', p_actor::text, true);
  perform set_config('app.actor_kind', 'user', true);
  if app.team_actor(p_actor) <> 'admin' then
    raise exception 'guard:team_admin_only' using errcode = 'P0001';
  end if;
  if char_length(v_title) not between 1 and 80 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  select array_agg(distinct m) into v_members from unnest(coalesce(p_members, '{}') || p_actor) m;
  if cardinality(v_members) not between 2 and 200 then
    raise exception 'guard:team_members' using errcode = 'P0001';
  end if;
  if exists (select 1 from unnest(v_members) m where not exists (select 1 from public.profiles p where p.id = m and p.active)) then
    raise exception 'guard:team_members' using errcode = 'P0001';
  end if;
  insert into public.team_chats (kind, title, created_by) values ('group', v_title, p_actor) returning id into v_id;
  insert into public.team_chat_members (chat_id, profile_id, added_by) select v_id, m, p_actor from unnest(v_members) m;
  perform app.team_system_message(v_id, format('%s создал(а) группу «%s»', (select full_name from public.profiles where id = p_actor), v_title));
  return v_id;
end
$$;

-- Группа: название и состав (руководитель). Новому участнику непрочитанным становится только новое.
create or replace function public.svc_team_update_group(p_actor uuid, p_chat uuid, p_title text, p_members uuid[]) returns void
language plpgsql set search_path = '' as $$
declare
  v_chat public.team_chats;
  v_title text := btrim(coalesce(p_title, ''));
  v_members uuid[];
  v_actor_name text := (select full_name from public.profiles where id = p_actor);
  v_added text;
  v_removed text;
  v_last bigint;
begin
  perform set_config('app.actor_id', p_actor::text, true);
  perform set_config('app.actor_kind', 'user', true);
  if app.team_actor(p_actor) <> 'admin' then
    raise exception 'guard:team_admin_only' using errcode = 'P0001';
  end if;
  select * into v_chat from public.team_chats where id = p_chat for update;
  if v_chat.id is null or v_chat.kind <> 'group' then
    raise exception 'guard:team_chat_missing' using errcode = 'P0001';
  end if;
  if v_chat.archived_at is not null then
    raise exception 'guard:team_chat_archived' using errcode = 'P0001';
  end if;
  if char_length(v_title) not between 1 and 80 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  select array_agg(distinct m) into v_members from unnest(coalesce(p_members, '{}')) m;
  if coalesce(cardinality(v_members), 0) not between 2 and 200 then
    raise exception 'guard:team_members' using errcode = 'P0001';
  end if;
  -- добавлять можно только активных; уже состоящий отключённый может остаться
  if exists (
    select 1 from unnest(v_members) m
    where not exists (select 1 from public.profiles p where p.id = m and p.active)
      and not exists (select 1 from public.team_chat_members x where x.chat_id = p_chat and x.profile_id = m and x.left_at is null)
  ) then
    raise exception 'guard:team_members' using errcode = 'P0001';
  end if;

  if v_title <> v_chat.title then
    update public.team_chats set title = v_title where id = p_chat;
    perform app.team_system_message(p_chat, format('%s переименовал(а) группу: «%s»', v_actor_name, v_title));
  end if;

  select string_agg(p.full_name, ', ' order by p.full_name) into v_removed
  from public.team_chat_members x join public.profiles p on p.id = x.profile_id
  where x.chat_id = p_chat and x.left_at is null and not (x.profile_id = any (v_members));
  update public.team_chat_members set left_at = now()
   where chat_id = p_chat and left_at is null and not (profile_id = any (v_members));

  select coalesce(max(seq), 0) into v_last from public.team_messages where chat_id = p_chat;
  select string_agg(p.full_name, ', ' order by p.full_name) into v_added
  from unnest(v_members) m join public.profiles p on p.id = m
  where not exists (select 1 from public.team_chat_members x where x.chat_id = p_chat and x.profile_id = m and x.left_at is null);
  insert into public.team_chat_members (chat_id, profile_id, added_by, last_read_seq)
  select p_chat, m, p_actor, v_last from unnest(v_members) m
  on conflict (chat_id, profile_id) do update
    set left_at = null, joined_at = now(), added_by = excluded.added_by, last_read_seq = greatest(public.team_chat_members.last_read_seq, excluded.last_read_seq)
    where public.team_chat_members.left_at is not null;

  if v_added is not null then
    perform app.team_system_message(p_chat, format('%s добавил(а): %s', v_actor_name, v_added));
  end if;
  if v_removed is not null then
    perform app.team_system_message(p_chat, format('%s убрал(а) из группы: %s', v_actor_name, v_removed));
  end if;
end
$$;

-- Группа в архив (руководитель): пропадает из списка, переписка сохраняется.
create or replace function public.svc_team_archive_group(p_actor uuid, p_chat uuid) returns void
language plpgsql set search_path = '' as $$
begin
  perform set_config('app.actor_id', p_actor::text, true);
  perform set_config('app.actor_kind', 'user', true);
  if app.team_actor(p_actor) <> 'admin' then
    raise exception 'guard:team_admin_only' using errcode = 'P0001';
  end if;
  update public.team_chats set archived_at = now() where id = p_chat and kind = 'group' and archived_at is null;
  if not found then
    raise exception 'guard:team_chat_missing' using errcode = 'P0001';
  end if;
  perform app.team_system_message(p_chat, format('%s закрыл(а) группу', (select full_name from public.profiles where id = p_actor)));
end
$$;

-- Сообщение: текст или файл (файл сервер уже проверил и положил в хранилище). Повтор с тем же client_msg_id — то же сообщение.
create or replace function public.svc_team_send(p_actor uuid, p_chat uuid, p_client_msg_id uuid, p_body text, p_media jsonb)
returns table (id uuid, seq bigint)
language plpgsql set search_path = '' as $$
declare
  v_role public.user_role := app.team_actor(p_actor);
  v_body text := nullif(btrim(coalesce(p_body, ''), E' \t\r\n'), '');
  v_id uuid;
  v_seq bigint;
begin
  select m.id, m.seq into v_id, v_seq from public.team_messages m where m.author_id = p_actor and m.client_msg_id = p_client_msg_id;
  if v_id is not null then
    if (select m.chat_id from public.team_messages m where m.id = v_id) <> p_chat then
      raise exception 'invalid' using errcode = '22023';
    end if;
    return query select v_id, v_seq;
    return;
  end if;
  perform app.team_can_post(p_actor, v_role, p_chat);
  if p_client_msg_id is null or char_length(coalesce(v_body, '')) > 4000 then
    raise exception 'invalid' using errcode = '22023';
  end if;
  if p_media is null then
    if v_body is null then
      raise exception 'invalid' using errcode = '22023';
    end if;
    insert into public.team_messages (chat_id, author_id, kind, body, client_msg_id)
    values (p_chat, p_actor, 'text', v_body, p_client_msg_id)
    returning team_messages.id, team_messages.seq into v_id, v_seq;
  else
    if not (p_media ->> 'path' like format('chat/%s/%%', p_chat)) then
      raise exception 'invalid' using errcode = '22023';
    end if;
    insert into public.team_messages (chat_id, author_id, kind, body, client_msg_id, media_kind, media_path, media_mime, media_size, media_name, media_status)
    values (p_chat, p_actor, 'media', v_body, p_client_msg_id, p_media ->> 'kind', p_media ->> 'path', p_media ->> 'mime',
            (p_media ->> 'size')::bigint, nullif(left(p_media ->> 'name', 200), ''), 'stored')
    returning team_messages.id, team_messages.seq into v_id, v_seq;
  end if;
  perform app.team_after_post(p_actor, p_chat, v_seq);
  return query select v_id, v_seq;
end
$$;

-- Прочитано до сообщения p_seq (не дальше последнего в чате).
create or replace function public.svc_team_mark_read(p_actor uuid, p_chat uuid, p_seq bigint) returns void
language plpgsql set search_path = '' as $$
begin
  perform app.team_actor(p_actor);
  update public.team_chat_members
     set last_read_seq = least(p_seq, (select coalesce(max(m.seq), 0) from public.team_messages m where m.chat_id = p_chat))
   where chat_id = p_chat and profile_id = p_actor and left_at is null and last_read_seq < p_seq;
end
$$;

-- Удалить сообщение: своё (руководитель — любое в группе). Задачу так не удалить — её отменяют. Возвращает путь файла,
-- который сервер удалит из хранилища.
create or replace function public.svc_team_delete_message(p_actor uuid, p_message uuid) returns text
language plpgsql set search_path = '' as $$
declare
  v_role public.user_role := app.team_actor(p_actor);
  v_msg public.team_messages;
  v_kind text;
begin
  select * into v_msg from public.team_messages where id = p_message for update;
  if v_msg.id is null then
    raise exception 'guard:team_chat_missing' using errcode = 'P0001';
  end if;
  select kind into v_kind from public.team_chats where id = v_msg.chat_id;
  if not (v_msg.author_id = p_actor
          and exists (select 1 from public.team_chat_members m where m.chat_id = v_msg.chat_id and m.profile_id = p_actor and m.left_at is null))
     and not (v_role = 'admin' and v_kind = 'group') then
    raise exception 'guard:team_not_author' using errcode = 'P0001';
  end if;
  if v_msg.kind not in ('text', 'media') then
    raise exception 'guard:team_not_author' using errcode = 'P0001';
  end if;
  if v_msg.deleted_at is not null then
    return null;
  end if;
  update public.team_messages
     set deleted_at = now(), body = null, media_status = case when media_status = 'stored' then 'deleted' else media_status end
   where id = p_message;
  return case when v_msg.media_status = 'stored' then v_msg.media_path end;
end
$$;

-- Задача из чата. Ставит руководитель или менеджер; исполнители — активные участники чата (руководитель, менеджер).
-- Один исполнитель → single; несколько → shared (общая) или each (каждому своя).
create or replace function public.svc_team_create_task(
  p_actor uuid, p_chat uuid, p_client_msg_id uuid, p_mode text, p_assignees uuid[],
  p_title text, p_description text, p_due_at timestamptz
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_role public.user_role := app.team_actor(p_actor);
  v_chat public.team_chats;
  v_assignees uuid[];
  v_mode text;
  v_title text := btrim(coalesce(p_title, ''));
  v_desc text := nullif(btrim(coalesce(p_description, '')), '');
  v_tt uuid;
  v_id uuid;
  v_seq bigint;
  v_actor_name text := (select full_name from public.profiles where id = p_actor);
begin
  perform set_config('app.actor_id', p_actor::text, true);
  perform set_config('app.actor_kind', 'user', true);
  select m.id into v_id from public.team_messages m where m.author_id = p_actor and m.client_msg_id = p_client_msg_id;
  if v_id is not null then
    return v_id;
  end if;
  if v_role not in ('admin', 'manager') then
    raise exception 'guard:team_task_role' using errcode = 'P0001';
  end if;
  v_chat := app.team_can_post(p_actor, v_role, p_chat);
  if p_client_msg_id is null or char_length(v_title) not between 1 and 200 or char_length(coalesce(v_desc, '')) > 2000 or p_due_at is null then
    raise exception 'invalid' using errcode = '22023';
  end if;
  select array_agg(distinct a) into v_assignees from unnest(coalesce(p_assignees, '{}')) a;
  if coalesce(cardinality(v_assignees), 0) not between 1 and 200 then
    raise exception 'guard:team_task_assignees' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from unnest(v_assignees) a
    where not exists (
      select 1 from public.team_chat_members m join public.profiles p on p.id = m.profile_id
      where m.chat_id = p_chat and m.profile_id = a and m.left_at is null and p.active and p.role in ('admin', 'manager')
    )
  ) then
    raise exception 'guard:team_task_assignees' using errcode = 'P0001';
  end if;
  v_mode := case when cardinality(v_assignees) = 1 then 'single' else p_mode end;
  if v_mode not in ('single', 'shared', 'each') or (v_mode = 'single' and cardinality(v_assignees) <> 1) then
    raise exception 'invalid' using errcode = '22023';
  end if;

  insert into public.team_tasks (chat_id, mode, title, description, due_at, created_by)
  values (p_chat, v_mode, v_title, v_desc, p_due_at, p_actor) returning id into v_tt;
  insert into public.tasks (assignee_id, kind, title, description, due_at, created_by, team_task_id)
  select a, 'other', v_title, v_desc, p_due_at, p_actor, v_tt from unnest(v_assignees) a;
  insert into public.team_messages (chat_id, author_id, kind, body, client_msg_id, team_task_id)
  values (p_chat, p_actor, 'task', v_title, p_client_msg_id, v_tt)
  returning team_messages.id, team_messages.seq into v_id, v_seq;
  perform app.team_after_post(p_actor, p_chat, v_seq);

  insert into public.notifications (user_id, kind, task_id, title, body, link, dedupe_key)
  select t.assignee_id, 'team_task', t.id, left(format('Новая задача: %s', v_title), 200),
         left(format('От %s%s', v_actor_name, case when v_chat.kind = 'group' then format(' · %s', v_chat.title) else '' end), 1000),
         format('/team?c=%s', p_chat), format('tt:%s', t.id)
  from public.tasks t
  where t.team_task_id = v_tt and t.assignee_id <> p_actor
  on conflict (dedupe_key) do nothing;
  return v_id;
end
$$;

-- Отменить задачу из чата целиком (постановщик или руководитель): все открытые задачи по ней.
create or replace function public.svc_team_cancel_task(p_actor uuid, p_team_task uuid) returns int
language plpgsql set search_path = '' as $$
declare
  v_role public.user_role := app.team_actor(p_actor);
  v_tt public.team_tasks;
  n int;
begin
  perform set_config('app.actor_id', p_actor::text, true);
  perform set_config('app.actor_kind', 'user', true);
  select * into v_tt from public.team_tasks where id = p_team_task;
  if v_tt.id is null then
    raise exception 'guard:team_chat_missing' using errcode = 'P0001';
  end if;
  if v_tt.created_by <> p_actor and v_role <> 'admin' then
    raise exception 'guard:team_not_author' using errcode = 'P0001';
  end if;
  update public.tasks set status = 'cancelled', completed_at = now(), completed_by = p_actor
   where team_task_id = p_team_task and status = 'open';
  get diagnostics n = row_count;
  return n;
end
$$;

-- Срок хранения файлов чата — как у переписки с клиентами (видео 55 дней, остальное 90).
create or replace function public.svc_team_file_retention_candidates(p_video_days int, p_other_days int, p_limit int)
returns table (id uuid, storage_path text)
language sql stable set search_path = '' as $$
  select m.id, m.media_path
  from public.team_messages m
  where m.media_status = 'stored'
    and m.created_at < now() - make_interval(days => case when m.media_kind = 'video' then p_video_days else p_other_days end)
  order by m.created_at
  limit least(greatest(p_limit, 1), 500)
$$;

create or replace function public.svc_mark_team_files_expired(p_ids uuid[]) returns int
language plpgsql set search_path = '' as $$
declare
  n int;
begin
  update public.team_messages set media_status = 'expired' where id = any (p_ids) and media_status = 'stored';
  get diagnostics n = row_count;
  return n;
end
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.svc_team_open_direct(uuid, uuid)',
    'public.svc_team_create_group(uuid, text, uuid[])',
    'public.svc_team_update_group(uuid, uuid, text, uuid[])',
    'public.svc_team_archive_group(uuid, uuid)',
    'public.svc_team_send(uuid, uuid, uuid, text, jsonb)',
    'public.svc_team_mark_read(uuid, uuid, bigint)',
    'public.svc_team_delete_message(uuid, uuid)',
    'public.svc_team_create_task(uuid, uuid, uuid, text, uuid[], text, text, timestamptz)',
    'public.svc_team_cancel_task(uuid, uuid)',
    'public.svc_team_file_retention_candidates(int, int, int)',
    'public.svc_mark_team_files_expired(uuid[])'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$$;

-- ── Чтение (RLS как при обычном чтении) ──

-- Список чатов: последнее сообщение, непрочитанные, собеседник личного чата. Пустой личный чат виден только тому,
-- кто его открыл (собеседнику — с первого сообщения). Архивные группы не показываются.
create or replace function public.rpt_team_chats()
returns table (
  id uuid, kind text, title text, peer_id uuid, member boolean, last_message_at timestamptz, unread int,
  last_seq bigint, last_kind text, last_body text, last_author_id uuid, last_deleted boolean, last_media_kind text
)
language sql stable security invoker set search_path = '' as $$
  select c.id, c.kind, c.title,
         case when c.kind = 'direct' then (
           select x.profile_id from public.team_chat_members x where x.chat_id = c.id and x.profile_id <> (select auth.uid()) limit 1
         ) end,
         me.profile_id is not null,
         c.last_message_at,
         case when me.profile_id is null then 0 else (
           select count(*)::int from public.team_messages u
           where u.chat_id = c.id and u.seq > me.last_read_seq and u.author_id is not null
             and u.author_id <> (select auth.uid()) and u.deleted_at is null
         ) end,
         l.seq, l.kind, l.body, l.author_id, l.deleted_at is not null, l.media_kind
  from public.team_chats c
  left join public.team_chat_members me on me.chat_id = c.id and me.profile_id = (select auth.uid()) and me.left_at is null
  left join lateral (
    select m.seq, m.kind, m.body, m.author_id, m.deleted_at, m.media_kind
    from public.team_messages m where m.chat_id = c.id order by m.seq desc limit 1
  ) l on true
  where c.archived_at is null
    and (c.kind = 'group' or c.last_message_at is not null or c.created_by = (select auth.uid()))
  order by c.last_message_at desc nulls last, c.created_at desc
$$;

-- Непрочитанных сообщений во всех моих чатах — для значка в меню.
create or replace function public.rpt_team_unread_total() returns int
language sql stable security invoker set search_path = '' as $$
  select count(*)::int
  from public.team_chat_members me
  join public.team_chats c on c.id = me.chat_id and c.archived_at is null
  join public.team_messages u on u.chat_id = me.chat_id and u.seq > me.last_read_seq
  where me.profile_id = (select auth.uid()) and me.left_at is null
    and u.author_id is not null and u.author_id <> (select auth.uid()) and u.deleted_at is null
$$;

revoke all on function public.rpt_team_chats() from public, anon;
revoke all on function public.rpt_team_unread_total() from public, anon;
grant execute on function public.rpt_team_chats() to authenticated, service_role;
grant execute on function public.rpt_team_unread_total() to authenticated, service_role;
