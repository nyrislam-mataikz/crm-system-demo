-- Внутренний чат команды (09.12):
--  • личный чат — один на пару, читают только двое (руководитель чужие личные не видит); группы создаёт руководитель;
--  • задачи из чата: одному, общая (выполнил один — закрыта у всех, постановщику «выполнено»), каждому своя;
--    ставит руководитель или менеджер, исполнитель — участник чата (не замерщик);
--  • непрочитанные — чужие сообщения после отметки «прочитано»; своё и системное не считаются;
--  • сообщение не переписать, удалить — своё; архивная группа — только чтение; файлы — по сроку хранения.
-- Данные 001–035: a1 (руководитель). Здесь: t1, t2 — менеджеры, t3 — замерщик.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000003601', 'team-1@test.kz'),
  ('00000000-0000-0000-0000-000000003602', 'team-2@test.kz'),
  ('00000000-0000-0000-0000-000000003603', 'team-3@test.kz');
insert into public.profiles (id, full_name, email, role, active, team, auto_assign) values
  ('00000000-0000-0000-0000-000000003601', 'Чат Первый', 'team-1@test.kz', 'manager', true, 'sales', false),
  ('00000000-0000-0000-0000-000000003602', 'Чат Второй', 'team-2@test.kz', 'manager', true, 'sales', false),
  ('00000000-0000-0000-0000-000000003603', 'Чат Замерщик', 'team-3@test.kz', 'measurer', true, 'sales', false);

create temp table tc (k text primary key, v uuid);
grant all on tc to authenticated, service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-000000003601"}', false);
end $$;
do $$
declare
  t1 constant uuid := '00000000-0000-0000-0000-000000003601';
  t2 constant uuid := '00000000-0000-0000-0000-000000003602';
  t3 constant uuid := '00000000-0000-0000-0000-000000003603';
  a1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  dm uuid;
  g uuid;
  m1 uuid;
  m2 uuid;
  n int;
  r record;
  p text;
begin
  -- личный чат: один на пару, с собой нельзя
  dm := public.svc_team_open_direct(t1, t2);
  assert public.svc_team_open_direct(t2, t1) = dm, 'второй раз — тот же личный чат';
  insert into tc values ('dm', dm);
  begin
    perform public.svc_team_open_direct(t1, t1);
    raise exception 'чат с самим собой';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_self' then raise; end if;
  end;

  -- сообщение; повтор с тем же client_msg_id — то же сообщение
  select id into m1 from public.svc_team_send(t1, dm, '00000000-0000-0000-0000-00000000c001', '  Привет  ', null);
  assert (select id from public.svc_team_send(t1, dm, '00000000-0000-0000-0000-00000000c001', 'Привет', null)) = m1, 'повтор не создаёт дубль';
  assert (select body from public.team_messages where id = m1) = 'Привет', 'пробелы по краям убраны';
  insert into tc values ('m1', m1);
  perform public.svc_team_send(t1, dm, '00000000-0000-0000-0000-00000000c002', 'Как дела?', null);
  begin
    perform public.svc_team_send(t1, dm, '00000000-0000-0000-0000-00000000c003', '   ', null);
    raise exception 'пустое сообщение';
  exception when invalid_parameter_value then null;
  end;
  -- посторонний (замерщик) в чужой личный чат не пишет
  begin
    perform public.svc_team_send(t3, dm, '00000000-0000-0000-0000-00000000c004', 'Я тут', null);
    raise exception 'посторонний написал в личный чат';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_chat_missing' then raise; end if;
  end;

  -- группа: только руководитель; он сам — участник
  begin
    perform public.svc_team_create_group(t1, 'Продажи', array[t2]);
    raise exception 'менеджер создал группу';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_admin_only' then raise; end if;
  end;
  g := public.svc_team_create_group(a1, ' Продажи ', array[t1, t2, t3]);
  insert into tc values ('g', g);
  assert (select title from public.team_chats where id = g) = 'Продажи', 'название без пробелов';
  assert (select count(*) from public.team_chat_members where chat_id = g and left_at is null) = 4, 'трое + руководитель';
  assert (select count(*) from public.team_messages where chat_id = g and kind = 'system') = 1, 'системное «создал группу»';
  perform public.svc_team_send(t2, g, '00000000-0000-0000-0000-00000000c010', 'Всем привет', null);
  perform public.svc_team_send(t3, g, '00000000-0000-0000-0000-00000000c011', 'Замер на завтра', null);

  -- задачи: замерщик не ставит; замерщику не ставят
  begin
    perform public.svc_team_create_task(t3, g, '00000000-0000-0000-0000-00000000c020', 'single', array[t1], 'Задача', null, now() + interval '1 day');
    raise exception 'замерщик поставил задачу';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_task_role' then raise; end if;
  end;
  begin
    perform public.svc_team_create_task(t1, g, '00000000-0000-0000-0000-00000000c021', 'single', array[t3], 'Задача', null, now() + interval '1 day');
    raise exception 'задача замерщику';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_task_assignees' then raise; end if;
  end;
  begin
    perform public.svc_team_create_task(t1, dm, '00000000-0000-0000-0000-00000000c022', 'single', array[a1], 'Задача', null, now() + interval '1 day');
    raise exception 'задача не участнику чата';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_task_assignees' then raise; end if;
  end;

  -- общая задача t2 и a1 (ставит t1): выполнил t2 — закрыта и у a1; t1 — «выполнено»
  m2 := public.svc_team_create_task(t1, g, '00000000-0000-0000-0000-00000000c023', 'shared', array[t2, a1], ' Обзвонить базу ', 'до обеда', now() + interval '1 day');
  insert into tc values ('shared', (select team_task_id from public.team_messages where id = m2));
  assert (select mode from public.team_tasks where id = (select v from tc where k = 'shared')) = 'shared', 'общая';
  assert (select count(*) from public.tasks where team_task_id = (select v from tc where k = 'shared') and status = 'open' and deal_id is null) = 2, 'две задачи CRM';
  assert (select count(*) from public.notifications where kind = 'team_task' and dedupe_key like 'tt:%'
          and task_id in (select id from public.tasks where team_task_id = (select v from tc where k = 'shared'))) = 2, 'уведомления исполнителям';
  assert public.svc_team_create_task(t1, g, '00000000-0000-0000-0000-00000000c023', 'shared', array[t2, a1], 'Обзвонить базу', null, now()) = m2, 'повтор — та же задача';
  update public.tasks set status = 'done', completed_at = now(), completed_by = t2
   where team_task_id = (select v from tc where k = 'shared') and assignee_id = t2;
  assert (select count(*) from public.tasks where team_task_id = (select v from tc where k = 'shared') and status = 'done' and completed_by = t2) = 2, 'общая закрыта у всех';
  assert (select count(*) from public.notifications where kind = 'team_task_done' and user_id = t1) = 1, 'постановщику — одно «выполнено»';
  -- вернул в работу — у всех
  update public.tasks set status = 'open', completed_at = null, completed_by = null
   where team_task_id = (select v from tc where k = 'shared') and assignee_id = a1;
  assert (select count(*) from public.tasks where team_task_id = (select v from tc where k = 'shared') and status = 'open') = 2, 'общая снова открыта у всех';

  -- каждому своя: t1 и t2 (ставит a1); выполнил t1 — у t2 открыта
  m2 := public.svc_team_create_task(a1, g, '00000000-0000-0000-0000-00000000c024', 'each', array[t1, t2], 'Отчёт за день', null, now() + interval '2 hours');
  insert into tc values ('each', (select team_task_id from public.team_messages where id = m2));
  update public.tasks set status = 'done', completed_at = now(), completed_by = t1
   where team_task_id = (select v from tc where k = 'each') and assignee_id = t1;
  assert (select status from public.tasks where team_task_id = (select v from tc where k = 'each') and assignee_id = t2) = 'open', 'у t2 своя — открыта';

  -- один исполнитель — single, даже если просили «общую»
  m2 := public.svc_team_create_task(t1, dm, '00000000-0000-0000-0000-00000000c025', 'shared', array[t2], 'Перезвони клиенту', null, now() + interval '1 hour');
  insert into tc values ('single', (select team_task_id from public.team_messages where id = m2));
  assert (select mode from public.team_tasks where id = (select v from tc where k = 'single')) = 'single', 'один исполнитель — single';

  -- отменить: постановщик или руководитель
  begin
    perform public.svc_team_cancel_task(t2, (select v from tc where k = 'single'));
    raise exception 'отменил не постановщик';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_not_author' then raise; end if;
  end;
  assert public.svc_team_cancel_task(t1, (select v from tc where k = 'single')) = 1, 'постановщик отменил';

  -- удалить: своё; чужое — нет; задачу — нет
  begin
    perform public.svc_team_delete_message(t2, m1);
    raise exception 'удалил чужое';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_not_author' then raise; end if;
  end;
  begin
    perform public.svc_team_delete_message(t1, m2);
    raise exception 'удалил задачу';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_not_author' then raise; end if;
  end;

  -- файл: путь только своего чата; удаление возвращает путь файла
  begin
    perform public.svc_team_send(t1, dm, '00000000-0000-0000-0000-00000000c030', null,
      jsonb_build_object('kind', 'image', 'path', format('chat/%s/x.jpg', g), 'mime', 'image/jpeg', 'size', 1000));
    raise exception 'файл из чужого чата';
  exception when invalid_parameter_value then null;
  end;
  select id into m2 from public.svc_team_send(t1, dm, '00000000-0000-0000-0000-00000000c031', 'фото',
    jsonb_build_object('kind', 'image', 'path', format('chat/%s/y.jpg', dm), 'mime', 'image/jpeg', 'size', 1000, 'name', 'y.jpg'));
  p := public.svc_team_delete_message(t1, m2);
  assert p = format('chat/%s/y.jpg', dm), 'путь файла для удаления из хранилища';
  assert (select body is null and media_status = 'deleted' and deleted_at is not null from public.team_messages where id = m2), 'удалено';
  assert public.svc_team_delete_message(t1, m2) is null, 'повторное удаление — без файла';

  -- сообщение не переписать
  begin
    update public.team_messages set body = 'Подмена' where id = m1;
    raise exception 'текст переписан';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_message_immutable' then raise; end if;
  end;

  -- состав: t3 убран — писать больше не может
  perform public.svc_team_update_group(a1, g, 'Продажи', array[a1, t1, t2]);
  assert (select left_at is not null from public.team_chat_members where chat_id = g and profile_id = t3), 't3 убран';
  begin
    perform public.svc_team_send(t3, g, '00000000-0000-0000-0000-00000000c040', 'Я ещё тут', null);
    raise exception 'убранный написал';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_chat_missing' then raise; end if;
  end;
end $$;

-- ── что видят сотрудники ──
reset role;
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000003602","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
declare
  dm uuid := (select v from tc where k = 'dm');
  g uuid := (select v from tc where k = 'g');
begin
  assert (select count(*) from public.rpt_team_chats()) = 2, 't2: личный чат и группа';
  assert (select unread from public.rpt_team_chats() where id = dm) = 3, 't2: два сообщения и задача от t1 (удалённое фото не считается)';
  assert (select unread from public.rpt_team_chats() where id = g) = 3, 't2: в группе — сообщение t3 и две задачи (своё и системные не считаются)';
  assert (select peer_id from public.rpt_team_chats() where id = dm) = '00000000-0000-0000-0000-000000003601', 'собеседник — t1';
  assert public.rpt_team_unread_total() = 6, 't2: всего непрочитанных';
  -- t2 видит задачу «каждому своя» у t1 (постановщик и участники видят, кто выполнил)
  assert (select count(*) from public.tasks where team_task_id = (select v from tc where k = 'each')) = 2, 'задачи из чата видны участнику';
end $$;

reset role;
set role service_role;
do $$ begin perform set_config('request.jwt.claims', '{"role":"service_role"}', false); end $$;
do $$ begin
  perform public.svc_team_mark_read('00000000-0000-0000-0000-000000003602', (select v from tc where k = 'dm'), 9223372036854775807);
end $$;
reset role;
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000003602","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin
  assert (select unread from public.rpt_team_chats() where id = (select v from tc where k = 'dm')) = 0, 'прочитано';
  assert public.rpt_team_unread_total() = 3, 'осталась группа';
end $$;

-- замерщик убран из группы и не участник личного чата: ничего не видит
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000003603","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin
  assert (select count(*) from public.team_messages) = 0, 'замерщик: ни личного чата, ни группы после удаления';
  assert (select count(*) from public.rpt_team_chats()) = 0, 'замерщик: список пуст';
  assert (select count(*) from public.tasks where team_task_id is not null) = 0, 'замерщик: задачи чата не видит';
end $$;

-- руководитель: группы видит, чужой личный — нет; без MFA — ничего
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$ begin
  assert (select count(*) from public.team_messages where chat_id = (select v from tc where k = 'dm')) = 0, 'руководитель не читает чужой личный чат';
  assert (select count(*) from public.team_messages where chat_id = (select v from tc where k = 'g')) > 0, 'руководитель видит группу';
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin
  assert (select count(*) from public.team_chats) = 0, 'руководитель без MFA не видит чаты';
end $$;

-- менеджер не вызывает серверные функции
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000003601","role":"authenticated","aal":"aal1"}', false); end $$;
do $$ begin
  begin
    perform public.svc_team_send('00000000-0000-0000-0000-000000003601', (select v from tc where k = 'dm'), gen_random_uuid(), 'Напрямую', null);
    raise exception 'менеджер вызвал svc_team_send';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── собеседник отключён — в личный чат не написать; архивная группа — только чтение; сроки хранения ──
reset role;
update public.profiles set active = false where id = '00000000-0000-0000-0000-000000003602';
set role service_role;
do $$ begin perform set_config('request.jwt.claims', '{"role":"service_role"}', false); end $$;
do $$
declare
  t1 constant uuid := '00000000-0000-0000-0000-000000003601';
  a1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
begin
  begin
    perform public.svc_team_send(t1, (select v from tc where k = 'dm'), gen_random_uuid(), 'Ты тут?', null);
    raise exception 'написал отключённому';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_peer_inactive' then raise; end if;
  end;
  perform public.svc_team_archive_group(a1, (select v from tc where k = 'g'));
  begin
    perform public.svc_team_send(t1, (select v from tc where k = 'g'), gen_random_uuid(), 'Ещё сообщение', null);
    raise exception 'написал в архивную группу';
  exception when raise_exception then
    if sqlerrm <> 'guard:team_chat_archived' then raise; end if;
  end;
end $$;
reset role;
update public.profiles set active = true where id = '00000000-0000-0000-0000-000000003602';

-- старые файлы: видео старше 55 дней и фото старше 90 — к удалению, свежие — нет
insert into public.team_messages (chat_id, author_id, kind, client_msg_id, media_kind, media_path, media_mime, media_size, media_status, created_at)
select (select v from tc where k = 'dm'), '00000000-0000-0000-0000-000000003601', 'media', gen_random_uuid(), k, format('chat/%s/%s', (select v from tc where k = 'dm'), f),
       mime, 100, 'stored', now() - make_interval(days => d)
from (values ('video', 'old.mp4', 'video/mp4', 60), ('video', 'new.mp4', 'video/mp4', 10), ('image', 'mid.jpg', 'image/jpeg', 60), ('image', 'old.jpg', 'image/jpeg', 100)) v(k, f, mime, d);
set role service_role;
do $$
declare
  ids uuid[];
begin
  select array_agg(id) into ids from public.svc_team_file_retention_candidates(55, 90, 100);
  assert cardinality(ids) = 2, format('к удалению 2 файла (видео 60 дн., фото 100 дн.), получено %s', cardinality(ids));
  assert public.svc_mark_team_files_expired(ids) = 2, 'отмечены';
  assert (select count(*) from public.team_messages where media_status = 'expired') = 2, 'истёкшие';
end $$;
reset role;

select 'team chat: ok' as result;
