-- Пожелания клиента по дверям: описание двери проверяется так же, как в бланке замера; количество 1–99;
-- неизменяемые поля, мягкое удаление, журнал; менеджер видит, но писать напрямую не может; замерщик не видит.
-- Используются данные 001–014: a1 (руководитель), b1 (менеджер), c1 (замерщик).

create temp table dw (k text primary key, v uuid);
grant all on dw to authenticated, service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000b1"}', false);
end $$;

do $$
declare
  v_deal uuid := (select id from public.deals where archived_at is null order by created_at limit 1);
  v_id uuid;
  b1 constant uuid := '00000000-0000-0000-0000-0000000000b1';
begin
  insert into dw values ('deal', v_deal);
  -- пустое пожелание (только «одна дверь») и подробное — оба принимаются
  insert into public.deal_door_wishes (deal_id, spec, created_by) values (v_deal, '{}'::jsonb, b1);
  insert into public.deal_door_wishes (deal_id, qty, spec, created_by)
  values (v_deal, 3, '{"room":"Спальни","width_mm":800,"height_mm":2100,"opening":"left_in","coatings":["veneer"],"handle":true,"notes":"как у соседа"}', b1)
  returning id into v_id;
  insert into dw values ('wish', v_id);

  -- количество вне 1–99, размер вне пределов, лишний ключ, не объект — не принимаются
  begin
    insert into public.deal_door_wishes (deal_id, qty, spec, created_by) values (v_deal, 0, '{}', b1);
    raise exception 'количество 0';
  exception when check_violation then null;
  end;
  begin
    insert into public.deal_door_wishes (deal_id, qty, spec, created_by) values (v_deal, 100, '{}', b1);
    raise exception 'количество 100';
  exception when check_violation then null;
  end;
  begin
    insert into public.deal_door_wishes (deal_id, spec, created_by) values (v_deal, '{"width_mm":80}', b1);
    raise exception 'ширина 80 мм';
  exception when check_violation then null;
  end;
  begin
    insert into public.deal_door_wishes (deal_id, spec, created_by) values (v_deal, '{"price":100}', b1);
    raise exception 'лишний ключ';
  exception when check_violation then null;
  end;
  begin
    insert into public.deal_door_wishes (deal_id, spec, created_by) values (v_deal, '[{}]', b1);
    raise exception 'массив вместо двери';
  exception when check_violation then null;
  end;
  begin
    insert into public.deal_door_wishes (deal_id, spec, created_by) values (v_deal, '{"edge":"veneer","edge_color":"gold"}', b1);
    raise exception 'цвет у шпонированной кромки';
  exception when check_violation then null;
  end;

  -- правка: версия растёт; автор и сделка не меняются
  update public.deal_door_wishes set qty = 4, spec = spec || '{"height_mm":2400}' where id = v_id;
  assert (select version from public.deal_door_wishes where id = v_id) = 2, 'версия растёт';
  begin
    update public.deal_door_wishes set created_by = '00000000-0000-0000-0000-0000000000a1' where id = v_id;
    raise exception 'автор не меняется';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;

  -- удалить строку нельзя, только пометить; помеченная не правится
  begin
    delete from public.deal_door_wishes where id = v_id;
    raise exception 'удаление запрещено';
  exception when insufficient_privilege or raise_exception then
    if sqlerrm = 'удаление запрещено' then raise; end if;
  end;
  update public.deal_door_wishes set deleted_at = now(), deleted_by = b1 where deal_id = v_deal and spec = '{}'::jsonb;
  begin
    update public.deal_door_wishes set qty = 2 where deal_id = v_deal and spec = '{}'::jsonb;
    raise exception 'удалённое не правится';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;
  assert exists (select 1 from public.audit_log where table_name = 'deal_door_wishes' and record_id = v_id::text and action = 'update'), 'в журнале';
end $$;
reset role;

-- менеджер видит только неудалённые и писать сам не может
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.deal_door_wishes where deal_id = (select v from dw where k = 'deal')) = 1, 'менеджеру — без удалённого';
  assert (select qty from public.deal_door_wishes where id = (select v from dw where k = 'wish')) = 4, 'правка видна';
  begin
    update public.deal_door_wishes set qty = 1 where id = (select v from dw where k = 'wish');
    raise exception 'менеджер пишет напрямую';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.deal_door_wishes (deal_id, spec, created_by)
    values ((select v from dw where k = 'deal'), '{}', '00000000-0000-0000-0000-0000000000b1');
    raise exception 'менеджер добавляет напрямую';
  exception when insufficient_privilege then null;
  end;
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.deal_door_wishes) = 0, 'замерщику не видно';
exception when insufficient_privilege then null;
end $$;
reset role;

select 'door wishes: ok' as result;
