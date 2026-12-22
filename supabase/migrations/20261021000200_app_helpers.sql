-- Общие типы и хелперы.

create type public.user_role as enum ('admin', 'manager', 'measurer');
create type public.actor_kind as enum ('user', 'system', 'cron', 'webhook', 'import');

-- Бизнес-дата по Алматы. Только 'Asia/Almaty' — строку '+05' Postgres понял бы как UTC−5 (POSIX).
create or replace function app.biz_today() returns date
language sql stable set search_path = '' as $$
  select (now() at time zone 'Asia/Almaty')::date
$$;

-- Заголовок текущего HTTP-запроса PostgREST (или null вне API: pg_cron, psql).
create or replace function app.request_header(p_name text) returns text
language sql stable set search_path = '' as $$
  select nullif(current_setting('request.headers', true), '')::jsonb ->> lower(p_name)
$$;

-- Роль из JWT запроса: 'service_role' | 'authenticated' | 'anon'; вне API — текущая роль БД.
create or replace function app.jwt_role() returns text
language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', current_user::text)
$$;

-- Автор изменения для аудита: явный GUC (ставят RPC) > заголовок x-actor-id (только от service_role) > auth.uid().
create or replace function app.actor_id() returns uuid
language plpgsql stable set search_path = '' as $$
declare
  v text;
begin
  v := nullif(current_setting('app.actor_id', true), '');
  if v is not null then
    return v::uuid;
  end if;
  if app.jwt_role() = 'service_role' then
    v := nullif(app.request_header('x-actor-id'), '');
    if v ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return v::uuid;
    end if;
    return null;
  end if;
  return auth.uid();
end
$$;

create or replace function app.actor_kind() returns public.actor_kind
language plpgsql stable set search_path = '' as $$
declare
  v text;
begin
  v := nullif(current_setting('app.actor_kind', true), '');
  if v is null and app.jwt_role() = 'service_role' then
    v := nullif(app.request_header('x-actor-kind'), '');
  end if;
  if v in ('user', 'system', 'cron', 'webhook', 'import') then
    return v::public.actor_kind;
  end if;
  return case when auth.uid() is not null then 'user'::public.actor_kind else 'system'::public.actor_kind end;
end
$$;

create or replace function app.request_id() returns text
language sql stable set search_path = '' as $$
  select left(coalesce(nullif(current_setting('app.request_id', true), ''), app.request_header('x-request-id')), 64)
$$;

-- Режим импорта из amoCRM: защита этапов и построчный аудит пропускаются (пишется одно сводное событие).
create or replace function app.is_import() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(current_setting('app.import_mode', true), '') = 'on'
$$;

-- ── Универсальные триггеры ──

create or replace function app.tg_touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create or replace function app.tg_bump_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.version := old.version + 1;
  return new;
end
$$;

-- Записи «только добавление»: правка/удаление/очистка запрещены всем, включая service_role.
create or replace function app.tg_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'append_only' using errcode = 'P0001';
end
$$;

-- Справочники и документы не удаляются — только архив.
create or replace function app.tg_no_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'no_delete' using errcode = 'P0001';
end
$$;
