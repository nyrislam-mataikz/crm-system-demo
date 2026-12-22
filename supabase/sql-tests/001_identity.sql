-- Тесты доступа: сотрудники, настройки, журнал, лимиты.
-- Запуск: scripts/db/verify-local.sh (или psql на базе после `supabase db reset`).
-- Каждый блок переключает роль и «JWT» так же, как это делает PostgREST.

-- ── Данные ──
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@test.kz'),
  ('00000000-0000-0000-0000-0000000000b1', 'manager@test.kz'),
  ('00000000-0000-0000-0000-0000000000c1', 'measurer@test.kz'),
  ('00000000-0000-0000-0000-0000000000d1', 'gone@test.kz');

insert into public.profiles (id, full_name, email, role, active) values
  ('00000000-0000-0000-0000-0000000000a1', 'Руководитель', 'admin@test.kz', 'admin', true),
  ('00000000-0000-0000-0000-0000000000b1', 'Менеджер', 'manager@test.kz', 'manager', true),
  ('00000000-0000-0000-0000-0000000000c1', 'Замерщик', 'measurer@test.kz', 'measurer', true),
  ('00000000-0000-0000-0000-0000000000d1', 'Уволен', 'gone@test.kz', 'manager', false);

-- ── anon: ничего ──
set role anon;
do $$ begin perform set_config('request.jwt.claims', '{"role":"anon"}', false); end $$;
do $$
begin
  begin
    perform 1 from public.profiles limit 1;
    raise exception 'anon не должен читать profiles';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.svc_rate_limit_hit('x', 1, 60);
    raise exception 'anon не должен вызывать svc_*';
  exception when insufficient_privilege then null;
  end;
end
$$;
reset role;

-- ── менеджер ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.profiles) = 4, 'менеджер видит всю команду';
  assert (select count(*) from public.settings) = 1, 'менеджер видит настройки';
  assert (select count(*) from public.audit_log) = 0, 'менеджер не видит журнал';
  begin
    perform email from public.profiles limit 1;
    raise exception 'почта сотрудников не должна быть доступна';
  exception when insufficient_privilege then null;
  end;
  begin
    perform telegram_chat_id from public.profiles limit 1;
    raise exception 'telegram_chat_id не должен быть доступен';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.profiles set role = 'admin' where id = auth.uid();
    raise exception 'менеджер не может менять свою роль';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.audit_log (actor_kind, action) values ('user', 'forged');
    raise exception 'менеджер не может писать в журнал';
  exception when insufficient_privilege then null;
  end;
  begin
    perform app.biz_today();
    raise exception 'служебные функции app недоступны клиенту';
  exception when insufficient_privilege then null;
  end;
  assert app.effective_role() = 'manager', 'effective_role менеджера';
end
$$;
reset role;

-- ── замерщик: имена и роли коллег (внутренний чат, с 09.12), но не их почту; настройки — нет ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.profiles) > 1, 'замерщик видит коллег (имя, роль)';
  begin
    perform email from public.profiles limit 1;
    raise exception 'замерщик прочитал почту коллег';
  exception when insufficient_privilege then null;
  end;
  assert (select count(*) from public.settings) = 0, 'замерщик не видит настройки';
end
$$;
reset role;

-- ── руководитель без MFA (aal1): только свой профиль ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert app.effective_role() is null, 'руководитель без MFA не имеет роли';
  assert (select count(*) from public.profiles) = 1, 'руководитель без MFA видит только себя';
  assert (select count(*) from public.settings) = 0, 'руководитель без MFA не видит настройки';
  assert (select count(*) from public.audit_log) = 0, 'руководитель без MFA не видит журнал';
end
$$;
reset role;

-- ── руководитель с MFA (aal2): всё ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$
begin
  assert app.effective_role() = 'admin', 'руководитель с MFA';
  assert (select count(*) from public.profiles) = 4, 'руководитель видит всех';
  assert (select count(*) from public.audit_log) >= 4, 'руководитель видит журнал (создание профилей)';
end
$$;
reset role;

-- ── отключённый сотрудник: роли нет ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert app.effective_role() is null, 'у отключённого нет роли';
  assert (select count(*) from public.settings) = 0, 'отключённый не видит настройки';
end
$$;
reset role;

-- ── сервер (service_role): автор из заголовка, журнал неизменяем ──
set role service_role;
do $$ begin perform set_config('request.jwt.claims', '{"role":"service_role"}', false); end $$;
do $$ begin perform set_config('request.headers', '{"x-actor-id":"00000000-0000-0000-0000-0000000000a1","x-actor-kind":"user","x-request-id":"11111111-2222-3333-4444-555555555555"}', false); end $$;
update public.profiles set full_name = 'Менеджер Иванов' where id = '00000000-0000-0000-0000-0000000000b1';
do $$
declare
  r record;
begin
  select actor_id, actor_kind, changed_fields, request_id into r
  from public.audit_log where table_name = 'profiles' and action = 'update' order by id desc limit 1;
  assert r.actor_id = '00000000-0000-0000-0000-0000000000a1', 'автор изменения берётся из x-actor-id';
  assert r.actor_kind = 'user', 'вид автора';
  assert r.changed_fields = array['full_name'], 'записано изменённое поле';
  assert r.request_id = '11111111-2222-3333-4444-555555555555', 'request_id сохранён';
  begin
    update public.audit_log set action = 'tampered';
    raise exception 'service_role не может править журнал';
  exception when insufficient_privilege then null;
  end;
  assert public.svc_rate_limit_hit('test:key', 2, 60) = true, 'лимит: 1';
  assert public.svc_rate_limit_hit('test:key', 2, 60) = true, 'лимит: 2';
  assert public.svc_rate_limit_hit('test:key', 2, 60) = false, 'лимит: 3 — отказ';
  -- проверка без счёта: сколько ни проверяй, счётчик не растёт
  assert public.svc_rate_limit_check('test:peek', 1, 60) = true, 'check 1';
  assert public.svc_rate_limit_check('test:peek', 1, 60) = true, 'check 2 — счётчик не вырос';
  perform public.svc_rate_limit_hit('test:peek', 1, 60);
  assert public.svc_rate_limit_check('test:peek', 1, 60) = false, 'после неудачи — лимит';
end
$$;
do $$ begin perform set_config('request.headers', '', false); end $$;
reset role;

-- ── подделка автора: заголовок x-actor-id от не-сервера игнорируется ──
-- (клиент не может вызвать app.actor_id() сам — проверяем логику с JWT роли authenticated от имени владельца)
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin perform set_config('request.headers', '{"x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false); end $$;
do $$
begin
  assert app.actor_id() = '00000000-0000-0000-0000-0000000000b1', 'x-actor-id от не-сервера не доверяется';
end
$$;
do $$ begin perform set_config('request.headers', '', false); perform set_config('request.jwt.claims', '', false); end $$;

-- ── владелец таблицы (миграции/ручной SQL): журнал всё равно неизменяем ──
do $$
begin
  begin
    update public.audit_log set action = 'tampered';
    raise exception 'журнал должен быть неизменяем даже для владельца';
  exception when raise_exception then
    if sqlerrm <> 'append_only' then raise; end if;
  end;
  begin
    delete from public.profiles where id = '00000000-0000-0000-0000-0000000000d1';
    raise exception 'профили не удаляются';
  exception when raise_exception then
    if sqlerrm <> 'no_delete' then raise; end if;
  end;
  -- последнего руководителя понизить нельзя
  begin
    update public.profiles set role = 'manager' where id = '00000000-0000-0000-0000-0000000000a1';
    raise exception 'последнего руководителя нельзя понизить';
  exception when raise_exception then
    if sqlerrm <> 'guard:last_admin' then raise; end if;
  end;
  begin
    update public.profiles set active = false where id = '00000000-0000-0000-0000-0000000000a1';
    raise exception 'последнего руководителя нельзя отключить';
  exception when raise_exception then
    if sqlerrm <> 'guard:last_admin' then raise; end if;
  end;
end
$$;

select 'identity: ok' as result;

-- ── ступенчатая блокировка входа ──
set role service_role;
do $$
declare
  t timestamptz;
begin
  assert app.lock_minutes(4, 5) = 0 and app.lock_minutes(5, 5) = 1 and app.lock_minutes(10, 5) = 3
     and app.lock_minutes(15, 5) = 5 and app.lock_minutes(20, 5) = 15 and app.lock_minutes(25, 5) = 30
     and app.lock_minutes(30, 5) = 60 and app.lock_minutes(35, 5) = 90 and app.lock_minutes(7, 5) = 0, 'лестница 1-3-5-15-30-60-90';
  for i in 1..4 loop
    assert public.svc_login_failure('test:lock', 5) is null, 'до 5-й неудачи без паузы';
  end loop;
  assert public.svc_login_check('test:lock') is null, 'не заблокирован';
  t := public.svc_login_failure('test:lock', 5);
  assert t between now() + interval '59 seconds' and now() + interval '61 seconds', '5-я неудача — 1 минута';
  assert public.svc_login_check('test:lock') = t, 'заблокирован до t';
  for i in 6..9 loop perform public.svc_login_failure('test:lock', 5); end loop;
  t := public.svc_login_failure('test:lock', 5);
  assert t between now() + interval '179 seconds' and now() + interval '181 seconds', '10-я неудача — 3 минуты';
  perform public.svc_login_success('test:lock');
  assert public.svc_login_check('test:lock') is null, 'успешный вход снимает блокировку';
  assert public.svc_login_failure('test:lock', 5) is null, 'и счёт начинается заново';
  -- сутки без неудач — счёт заново
  update app.login_lockouts set failures = 9, last_failure_at = now() - interval '25 hours' where key = 'test:lock';
  assert public.svc_login_failure('test:lock', 5) is null, 'старые неудачи не считаются';
  assert (select failures from app.login_lockouts where key = 'test:lock') = 1, 'счётчик сброшен';
  perform public.svc_cleanup_limits();
end
$$;
reset role;
set role authenticated;
do $$
begin
  begin
    perform public.svc_login_failure('x', 5);
    raise exception 'клиент не должен вызывать';
  exception when insufficient_privilege then null;
  end;
end
$$;
reset role;
