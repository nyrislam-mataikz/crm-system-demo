-- Сумма КП и «что заказал» (29.11):
--  • в «Коммерческое отправлено» без суммы КП сделку не перевести; этап системный (не убрать, не перекодировать);
--  • сумма КП > 0, изменения сумм и «что заказал» пишутся в историю сделки;
--  • доска цеха: сводка по дверям из пожеланий клиента (или бланка замера), у сделок продаж — не считается.
-- Используются данные 001–029: b1 (менеджер).

reset role;
create temp table oa (k text primary key, v uuid);
grant all on oa to service_role;
insert into oa
select 'deal', d.id from public.deals d
where d.status = 'open' and d.archived_at is null and d.pipeline_id = (select id from public.pipelines where code = 'sales')
order by d.created_at limit 1;

set role service_role;
do $$
declare
  v_deal uuid := (select v from oa where k = 'deal');
  v_commercial uuid := (
    select s.id from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.code = 'sales' and s.code = 'commercial'
  );
begin
  assert v_deal is not null, 'есть открытая сделка продаж';
  assert (select is_system from public.pipeline_stages where id = v_commercial), '«Коммерческое отправлено» — системный этап';
  perform set_config('app.actor_id', '00000000-0000-0000-0000-0000000000b1', true);

  update public.deals set offer_amount = null where id = v_deal;
  begin
    update public.deals set stage_id = v_commercial where id = v_deal;
    raise exception 'без суммы КП этап не ставится';
  exception when raise_exception then
    if sqlerrm <> 'guard:offer_amount_required' then raise; end if;
  end;

  begin
    update public.deals set offer_amount = 0 where id = v_deal;
    raise exception 'сумма КП — больше нуля';
  exception when check_violation then null;
  end;

  update public.deals set stage_id = v_commercial, offer_amount = 1250000 where id = v_deal;
  assert (select stage_id from public.deals where id = v_deal) = v_commercial, 'с суммой КП этап ставится';
  assert exists (
    select 1 from public.deal_events e where e.deal_id = v_deal and e.kind = 'fields_changed' and e.payload ? 'offer_amount'
  ), 'сумма КП — в истории сделки';
  assert (select offer_amount from public.deal_board_items where id = v_deal) = 1250000, 'сумма КП на доске';
  assert (select order_doors from public.deal_board_items where id = v_deal) is null, 'у продаж сводка дверей не считается';

  -- системный этап нельзя перекодировать
  begin
    update public.pipeline_stages set code = 'commercial_old' where id = v_commercial;
    raise exception 'системный этап не перекодировать';
  exception when raise_exception then
    if sqlerrm <> 'guard:system_stage' then raise; end if;
  end;

  -- «что заказал»: пустое нельзя (только null), длинное нельзя; изменение — в историю
  begin
    update public.deals set order_summary = '   ' where id = v_deal;
    raise exception 'пустое «что заказал» — только null';
  exception when check_violation then null;
  end;
  update public.deals set order_summary = 'Двери из шпона, 6 шт' where id = v_deal;
  assert exists (
    select 1 from public.deal_events e where e.deal_id = v_deal and e.kind = 'fields_changed' and e.payload ? 'order_summary'
  ), '«что заказал» — в истории сделки';

  -- в цех: сводка по пожеланиям клиента (2 шпон + 1 покраска)
  update public.deals
  set pipeline_id = (select id from public.pipelines where code = 'workshop'),
      stage_id = (select s.id from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.code = 'workshop' and s.code = 'w_new')
  where id = v_deal;
  -- пожелания из прошлых тестов убираем (как менеджер — пометкой), чтобы сводка была только по нашим
  update public.deal_door_wishes set deleted_at = now(), deleted_by = '00000000-0000-0000-0000-0000000000b1'
  where deal_id = v_deal and deleted_at is null;
  insert into public.deal_door_wishes (deal_id, qty, spec, created_by) values
    (v_deal, 2, '{"coatings":["veneer"]}', '00000000-0000-0000-0000-0000000000b1'),
    (v_deal, 1, '{"coatings":["paint"]}', '00000000-0000-0000-0000-0000000000b1');
  assert (select order_doors from public.deal_board_items where id = v_deal)
    = '{"src":"wishes","doors":3,"coatings":{"veneer":2,"paint":1}}'::jsonb,
    format('сводка по пожеланиям: %s', (select order_doors from public.deal_board_items where id = v_deal));
  assert (select order_summary from public.deal_board_items where id = v_deal) = 'Двери из шпона, 6 шт', '«что заказал» на доске';
  perform set_config('app.actor_id', '', true);
end $$;

reset role;
select 'offer amount and order summary: ok' as result;
