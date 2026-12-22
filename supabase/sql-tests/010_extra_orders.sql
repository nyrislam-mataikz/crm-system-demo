-- Доп. заказы сделки (лестница, мебель, перегородка): проверки значений, неизменяемые поля, мягкое удаление,
-- журнал, сумма сделки не меняется, права: менеджер видит, но писать напрямую не может; замерщик не видит.
-- Используются данные 001–009: a1 (руководитель), b1 (менеджер), c1 (замерщик).

create temp table xo (k text primary key, v uuid);
grant all on xo to authenticated, service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000b1"}', false);
end $$;

do $$
declare
  v_deal uuid := (select id from public.deals where archived_at is null order by created_at limit 1);
  v_amount numeric := (select amount from public.deals where id = (select id from public.deals where archived_at is null order by created_at limit 1));
  v_id uuid;
begin
  insert into xo values ('deal', v_deal);
  insert into public.deal_extra_orders (deal_id, kind, description, amount, created_by)
  values (v_deal, 'stairs', 'Лестница на второй этаж, 14 ступеней, дуб', 850000, '00000000-0000-0000-0000-0000000000b1')
  returning id into v_id;
  insert into xo values ('order', v_id);
  insert into public.deal_extra_orders (deal_id, kind, description, created_by)
  values (v_deal, 'partition', 'Перегородка в кабинет', '00000000-0000-0000-0000-0000000000b1');

  -- неизвестный вид, пустое описание, отрицательная сумма, чужая валюта — не принимаются
  begin
    insert into public.deal_extra_orders (deal_id, kind, description, created_by) values (v_deal, 'kitchen', 'кухня', '00000000-0000-0000-0000-0000000000b1');
    raise exception 'неизвестный вид';
  exception when check_violation then null;
  end;
  begin
    insert into public.deal_extra_orders (deal_id, kind, description, created_by) values (v_deal, 'other', '   ', '00000000-0000-0000-0000-0000000000b1');
    raise exception 'пустое описание';
  exception when check_violation then null;
  end;
  begin
    insert into public.deal_extra_orders (deal_id, kind, description, amount, created_by) values (v_deal, 'other', 'x', -1, '00000000-0000-0000-0000-0000000000b1');
    raise exception 'отрицательная сумма';
  exception when check_violation then null;
  end;
  begin
    insert into public.deal_extra_orders (deal_id, kind, description, currency, created_by) values (v_deal, 'other', 'x', 'USD', '00000000-0000-0000-0000-0000000000b1');
    raise exception 'другая валюта';
  exception when check_violation then null;
  end;

  -- правка: версия растёт; автор, сделка и валюта не меняются
  update public.deal_extra_orders set amount = 900000, description = 'Лестница на второй этаж, 15 ступеней, дуб' where id = v_id;
  assert (select version from public.deal_extra_orders where id = v_id) = 2, 'версия растёт';
  begin
    update public.deal_extra_orders set created_by = '00000000-0000-0000-0000-0000000000a1' where id = v_id;
    raise exception 'автор не меняется';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;

  -- сумма сделки от доп. заказов не меняется
  assert (select amount from public.deals where id = v_deal) is not distinct from v_amount, 'сумма сделки не тронута';

  -- удалить строку нельзя, только пометить; помеченная не правится
  begin
    delete from public.deal_extra_orders where id = v_id;
    raise exception 'удаление запрещено';
  exception when insufficient_privilege or raise_exception then
    if sqlerrm = 'удаление запрещено' then raise; end if;
  end;
  update public.deal_extra_orders set deleted_at = now(), deleted_by = '00000000-0000-0000-0000-0000000000b1'
  where deal_id = v_deal and kind = 'partition';
  begin
    update public.deal_extra_orders set description = 'вернуть' where deal_id = v_deal and kind = 'partition';
    raise exception 'удалённый не правится';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;
  assert exists (select 1 from public.audit_log where table_name = 'deal_extra_orders' and record_id = v_id::text and action = 'update'), 'в журнале';
end $$;
reset role;

-- менеджер видит только неудалённые и писать сам не может
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.deal_extra_orders where deal_id = (select v from xo where k = 'deal')) = 1, 'менеджеру — без удалённого';
  begin
    update public.deal_extra_orders set amount = 1 where id = (select v from xo where k = 'order');
    raise exception 'менеджер пишет напрямую';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.deal_extra_orders (deal_id, kind, description, created_by)
    values ((select v from xo where k = 'deal'), 'other', 'взлом', '00000000-0000-0000-0000-0000000000b1');
    raise exception 'менеджер добавляет напрямую';
  exception when insufficient_privilege then null;
  end;
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.deal_extra_orders) = 0, 'замерщику не видно';
exception when insufficient_privilege then null;
end $$;
reset role;

select 'extra orders: ok' as result;
