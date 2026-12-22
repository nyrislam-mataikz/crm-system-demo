-- Закрываем базу по умолчанию.
-- Supabase выдаёт anon/authenticated все права на новые объекты схемы public, а Postgres даёт PUBLIC
-- право EXECUTE на любую функцию. У нас браузер в базу не ходит: права выдаются только явно.

alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from public, anon, authenticated;
-- EXECUTE для PUBLIC выдаётся глобально, а отзыв «в схеме» его не снимает — отзываем глобально.
-- Дальше каждая функция получает EXECUTE только явно (svc_* → service_role, effective_role → authenticated).
alter default privileges for role postgres revoke execute on functions from public;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;

-- Служебная схема: хелперы для RLS и триггеров. Через API не публикуется.
-- Клиенту (authenticated) доступна только app.effective_role() — выдаётся явно в миграции identity.
create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated, service_role;
alter default privileges for role postgres in schema app grant execute on functions to service_role;

-- Схема для импорта из amoCRM: только service_role.
create schema if not exists import;
revoke all on schema import from public;
grant usage on schema import to service_role;

create extension if not exists pg_trgm with schema extensions;

-- GraphQL нам не нужен: меньше поверхность атаки (на облаке расширение может не дать себя удалить).
do $$
begin
  drop extension if exists pg_graphql;
exception when others then
  raise notice 'pg_graphql не удалён: %', sqlerrm;
end
$$;
