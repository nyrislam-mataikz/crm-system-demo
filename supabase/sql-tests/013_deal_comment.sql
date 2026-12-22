-- Комментарий в шапке бланка сделки: сохраняется, правка попадает в ленту сделки, пустой и слишком длинный не проходят.
-- Используются данные 001–012.

do $$
declare
  v_deal uuid := (select id from public.deals where archived_at is null and status = 'open' order by created_at desc limit 1);
  v_events int;
  v_payload jsonb;
begin
  v_events := (select count(*) from public.deal_events where deal_id = v_deal and kind = 'fields_changed');
  update public.deals set comment = 'Домофон 12, звонить за час' where id = v_deal;
  assert (select comment from public.deals where id = v_deal) = 'Домофон 12, звонить за час', 'комментарий сохранён';

  select payload into v_payload from public.deal_events
  where deal_id = v_deal and kind = 'fields_changed' and payload ? 'comment' limit 1;
  assert (select count(*) from public.deal_events where deal_id = v_deal and kind = 'fields_changed') = v_events + 1, 'правка — в ленте';
  assert v_payload -> 'comment' ->> 1 = 'Домофон 12, звонить за час', 'в ленте новое значение';

  begin
    update public.deals set comment = '   ' where id = v_deal;
    assert false, 'пустой комментарий не должен пройти';
  exception when check_violation then null;
  end;
  begin
    update public.deals set comment = repeat('я', 2001) where id = v_deal;
    assert false, 'комментарий длиннее 2000 не должен пройти';
  exception when check_violation then null;
  end;

  update public.deals set comment = null where id = v_deal;
end $$;

select 'deal comment: ok' as result;
