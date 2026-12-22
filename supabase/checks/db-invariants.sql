-- Проверка инвариантов безопасности базы. Запускается в CI после `supabase db reset`.
-- Любое нарушение → исключение → ненулевой код выхода psql (-v ON_ERROR_STOP=1).

do $$
declare
  r record;
  bad int := 0;
  -- нужны политикам RLS (видимость сделок менеджеру): только чтение, без побочных эффектов
  allowed_app_fns text[] := array['effective_role', 'sees_all_deals', 'sees_money', 'shared_pool_open', 'contact_has_deals', 'open_pipelines', 'erp_team_share', 'erp_metric', 'team_chat_visible'];
begin
  -- 1. RLS включён на всех таблицах наших схем
  for r in
    select n.nspname, c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and n.nspname in ('public', 'app', 'import') and not c.relrowsecurity
  loop
    raise warning 'RLS выключен: %.%', r.nspname, r.relname;
    bad := bad + 1;
  end loop;

  -- 2. У anon нет никаких прав на таблицы
  for r in
    select table_schema, table_name, privilege_type
    from information_schema.role_table_grants
    where grantee = 'anon' and table_schema in ('public', 'app', 'import')
  loop
    raise warning 'anon имеет % на %.%', r.privilege_type, r.table_schema, r.table_name;
    bad := bad + 1;
  end loop;

  -- 3. authenticated только читает (ни INSERT/UPDATE/DELETE/TRUNCATE, ни на уровне колонок)
  for r in
    select table_schema, table_name, privilege_type
    from information_schema.role_table_grants
    where grantee = 'authenticated' and table_schema in ('public', 'app', 'import') and privilege_type <> 'SELECT'
  loop
    raise warning 'authenticated имеет % на %.%', r.privilege_type, r.table_schema, r.table_name;
    bad := bad + 1;
  end loop;
  for r in
    select table_schema, table_name, column_name, privilege_type
    from information_schema.column_privileges
    where grantee = 'authenticated' and table_schema in ('public', 'app', 'import') and privilege_type <> 'SELECT'
  loop
    raise warning 'authenticated имеет % на колонку %.%.%', r.privilege_type, r.table_schema, r.table_name, r.column_name;
    bad := bad + 1;
  end loop;

  -- 4. Функции public недоступны клиентам (svc_* вызывает только сервер). Исключение — отчёты rpt_*: только чтение
  --    (STABLE — база не даст в них ничего изменить) и SECURITY INVOKER (RLS действует как при обычном чтении).
  for r in
    select p.oid::regprocedure as fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and (has_function_privilege('anon', p.oid, 'execute')
           or (has_function_privilege('authenticated', p.oid, 'execute')
               and not (p.proname like 'rpt\_%' and not p.prosecdef and p.provolatile in ('s', 'i'))))
  loop
    raise warning 'функция доступна клиенту: %', r.fn;
    bad := bad + 1;
  end loop;

  -- 5. Из схемы app клиенту доступны только функции для политик (allowed_app_fns); anon — ничего
  for r in
    select p.oid::regprocedure as fn, p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and (has_function_privilege('anon', p.oid, 'execute')
           or (has_function_privilege('authenticated', p.oid, 'execute') and p.proname <> all (allowed_app_fns)))
  loop
    raise warning 'служебная функция доступна клиенту: %', r.fn;
    bad := bad + 1;
  end loop;

  -- 6. Представления — только security_invoker (иначе обходят RLS)
  for r in
    select n.nspname, c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'v' and n.nspname = 'public'
      and not exists (
        select 1 from pg_options_to_table(c.reloptions) o
        where o.option_name = 'security_invoker' and o.option_value in ('true', 'on', '1')
      )
  loop
    raise warning 'представление без security_invoker: %.%', r.nspname, r.relname;
    bad := bad + 1;
  end loop;

  -- 7. SECURITY DEFINER — только с фиксированным search_path
  for r in
    select p.oid::regprocedure as fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'app') and p.prosecdef
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
  loop
    raise warning 'SECURITY DEFINER без search_path: %', r.fn;
    bad := bad + 1;
  end loop;

  -- 8. На storage.objects нет политик: файлы доступны только по подписанным ссылкам сервера
  for r in select policyname from pg_policies where schemaname = 'storage' and tablename = 'objects'
  loop
    raise warning 'политика на storage.objects: %', r.policyname;
    bad := bad + 1;
  end loop;

  -- 9. Журнал, платежи и статусы доставки сообщений — только добавление
  for r in
    select t.tbl from (values ('audit_log'), ('deal_payments'), ('chat_status_events'), ('call_events')) as t(tbl)
    where to_regclass('public.' || t.tbl) is not null
      and not exists (
        select 1 from pg_trigger tg
        join pg_proc pr on pr.oid = tg.tgfoid
        where tg.tgrelid = ('public.' || t.tbl)::regclass and pr.proname = 'tg_append_only'
      )
  loop
    raise warning 'нет триггера «только добавление» на public.%', r.tbl;
    bad := bad + 1;
  end loop;

  -- 10. Сервер не удаляет и не очищает бизнес-данные (TRUNCATE обходит построчные триггеры)
  for r in
    select table_schema, table_name, privilege_type
    from information_schema.role_table_grants
    where grantee = 'service_role' and table_schema = 'public'
      and (privilege_type = 'TRUNCATE'
           or (privilege_type = 'DELETE' and table_name not in ('telegram_link_tokens')))
  loop
    raise warning 'service_role имеет % на %.%', r.privilege_type, r.table_schema, r.table_name;
    bad := bad + 1;
  end loop;

  -- 11. Часовой пояс: Казахстан с 01.03.2024 — UTC+5
  if (timestamptz '2026-03-01 00:00:00+00' at time zone 'Asia/Almaty') <> timestamp '2026-03-01 05:00:00' then
    raise warning 'tzdata устарела: Asia/Almaty не UTC+5';
    bad := bad + 1;
  end if;

  if bad > 0 then
    raise exception 'Нарушено инвариантов безопасности: %', bad;
  end if;
  raise notice 'Инварианты базы соблюдены';
end
$$;
