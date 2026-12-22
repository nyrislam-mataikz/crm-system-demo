-- Скрипты в переписке: менеджер и руководитель видят неудалённые; писать напрямую нельзя (только сервер);
-- удаление — мягкое; автор не меняется; замерщик не видит.
-- Используются данные 001: a1 (руководитель), b1 (менеджер), c1 (замерщик).

create temp table ct (k text primary key, v uuid);
grant all on ct to authenticated, service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000b1"}', false);
end $$;
do $$
declare
  b1 constant uuid := '00000000-0000-0000-0000-0000000000b1';
  v uuid;
begin
  insert into public.chat_templates (title, body, created_by) values ('Адрес шоурума', 'Здравствуйте, {имя}! Мы на Абая 1.', b1) returning id into v;
  insert into ct values ('addr', v);
  insert into public.chat_templates (title, body, created_by) values ('Старый', 'убрать', b1) returning id into v;
  insert into ct values ('old', v);
  update public.chat_templates set deleted_at = now(), deleted_by = b1 where id = v;

  begin
    insert into public.chat_templates (title, body, created_by) values ('', 'x', b1);
    raise exception 'пустое название';
  exception when check_violation then null;
  end;
  begin
    update public.chat_templates set created_by = '00000000-0000-0000-0000-0000000000a1' where id = (select ct.v from ct where k = 'addr');
    raise exception 'автор меняется';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;
  begin
    update public.chat_templates set body = 'вернуть' where id = v;
    raise exception 'удалённый правится';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;
  begin
    delete from public.chat_templates where id = v;
    raise exception 'удаление строки';
  exception when insufficient_privilege or raise_exception then
    if sqlerrm = 'удаление строки' then raise; end if;
  end;
  update public.chat_templates set body = 'Мы на Абая 1, 2 этаж.' where id = (select ct.v from ct where k = 'addr');
  assert (select version from public.chat_templates where id = (select ct.v from ct where k = 'addr')) = 2, 'версия растёт';
  assert exists (select 1 from public.audit_log where table_name = 'chat_templates' and record_id = (select ct.v::text from ct where k = 'addr') and action = 'update'), 'в журнале';
end $$;
reset role;

set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert exists (select 1 from public.chat_templates where id = (select v from ct where k = 'addr')), 'менеджер видит скрипт';
  assert not exists (select 1 from public.chat_templates where id = (select v from ct where k = 'old')), 'удалённый не виден';
  begin
    insert into public.chat_templates (title, body, created_by) values ('x', 'y', '00000000-0000-0000-0000-0000000000b1');
    raise exception 'менеджер пишет напрямую';
  exception when insufficient_privilege then null;
  end;
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin assert (select count(*) from public.chat_templates) = 0, 'замерщику не видно'; end $$;
reset role;

select 'chat templates: ok' as result;
