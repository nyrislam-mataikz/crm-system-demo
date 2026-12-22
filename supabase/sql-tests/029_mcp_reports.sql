-- Отчёты через ИИ (MCP): mcp_reader читает только представления mcp (без телефонов/адресов), писать не может;
-- ключ работает только у действующего руководителя, отозванный — нет; каждый вызов — в журнал.
-- Данные 001–028: a1 (руководитель), b1 (менеджер).

insert into app.mcp_tokens (profile_id, label, token_hash) values
  ('00000000-0000-0000-0000-0000000000a1', 'тест руководителя', repeat('a', 64)),
  ('00000000-0000-0000-0000-0000000000b1', 'тест менеджера', repeat('b', 64));
insert into app.mcp_tokens (profile_id, label, token_hash, revoked_at) values
  ('00000000-0000-0000-0000-0000000000a1', 'отозван', repeat('c', 64), now());

set role mcp_reader;
do $$
declare
  v record;
  n int;
begin
  -- ключ руководителя — да; менеджера и отозванный — нет
  select * into v from mcp.auth(repeat('a', 64));
  assert v.profile_id = '00000000-0000-0000-0000-0000000000a1', 'ключ руководителя принят';
  assert not exists (select 1 from mcp.auth(repeat('b', 64))), 'ключ менеджера не принят';
  assert not exists (select 1 from mcp.auth(repeat('c', 64))), 'отозванный ключ не принят';
  assert not exists (select 1 from mcp.auth(repeat('d', 64))), 'чужой ключ не принят';
  perform mcp.log_call(v.token_id, 'query_sql', 'select 1', 1, 5, true);

  -- отчёты читаются, все сделки (RLS не мешает), но без контактов клиентов
  select count(*) into n from mcp.deals;
  assert n = (select count(*) from mcp.deals) and n > 0, 'сделки читаются';
  assert not exists (select 1 from information_schema.columns where table_schema = 'mcp' and column_name ~ 'phone_e164|email|address|body|customer_phone'),
    'в отчётах нет телефонов, почты, адресов и текстов';
  assert mcp.mask_digits('позвонить +7 (707) 123-45-67, сумма 150000') = 'позвонить ***, сумма 150000', 'телефон в тексте скрыт';
end $$;

-- таблицы CRM напрямую — нет
do $$
begin
  begin
    perform 1 from public.contacts limit 1;
    raise exception 'mcp_reader читает контакты';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from app.mcp_tokens limit 1;
    raise exception 'mcp_reader читает ключи';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from auth.users limit 1;
    raise exception 'mcp_reader читает пользователей';
  exception when insufficient_privilege then null;
  end;
end $$;

-- писать нельзя ни через представления, ни в таблицы
do $$
begin
  begin
    update mcp.deals set amount = 1;
    raise exception 'mcp_reader меняет сделки';
  exception when insufficient_privilege or read_only_sql_transaction or object_not_in_prerequisite_state then null;
  end;
  begin
    insert into app.mcp_audit (token_id, tool, ok) values (gen_random_uuid(), 'x', true);
    raise exception 'mcp_reader пишет в журнал напрямую';
  exception when insufficient_privilege or read_only_sql_transaction then null;
  end;
end $$;
reset role;

do $$ begin
  assert (select count(*) from app.mcp_audit where tool = 'query_sql') = 1, 'вызов записан в журнал';
  assert (select last_used_at is not null from app.mcp_tokens where token_hash = repeat('a', 64)), 'отмечено последнее использование';
end $$;

select 'mcp reports: ok' as result;
