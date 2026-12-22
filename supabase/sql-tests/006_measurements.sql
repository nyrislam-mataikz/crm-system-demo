-- Тесты наряда на замер и цифрового бланка: назначение (замерщик, срок, причина опоздания, шапка из сделки),
-- бланк по дверям (проверка структуры базой), версия, «Замер выполнен» (перенос в сделку, этап, заморозка), отмена, права.
-- Используются сотрудники a1/b1/c1 из 001.

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user"}', false);
end $$;

create temp table mw (k text primary key, v uuid, n int);
grant all on mw to service_role, authenticated;

-- ── сделка с предоплатой → замер ждёт назначения ──
do $$
declare
  r record;
  p record;
begin
  select * into r from public.svc_create_deal('00000000-0000-0000-0000-0000000000b1', null, 'Бахыт', '+77024445566',
    'Скрытые двери', 900000, 'Алматы', 'мкр. Самал, 5', '00000000-0000-0000-0000-0000000000b1', 'manual', 'new');
  select * into p from public.svc_record_payment('00000000-0000-0000-0000-0000000000b1', r.deal_id, 'prepayment', 630000, 'kaspi',
    ((now() at time zone 'Asia/Almaty')::date - 5), null, gen_random_uuid());
  assert p.measurement_id is not null, 'замер создан предоплатой';
  insert into mw values ('deal', r.deal_id, null), ('m', p.measurement_id, null);
  assert (select status from public.measurements where id = p.measurement_id) = 'pending', 'ждёт назначения';
end $$;

-- ── назначение ──
do $$
declare
  v_m uuid := (select v from mw where k = 'm');
  v_ver int := (select version from public.measurements where id = (select v from mw where k = 'm'));
  nv int;
begin
  begin
    perform public.svc_schedule_measurement('00000000-0000-0000-0000-0000000000b1', v_m, v_ver, '00000000-0000-0000-0000-0000000000b1',
      now() + interval '1 day', 60, null, null);
    raise exception 'назначить можно только замерщика';
  exception when raise_exception then
    if sqlerrm <> 'guard:not_a_measurer' then raise; end if;
  end;
  -- оплата была 5 дней назад → срок прошёл: без причины нельзя
  begin
    perform public.svc_schedule_measurement('00000000-0000-0000-0000-0000000000b1', v_m, v_ver, '00000000-0000-0000-0000-0000000000c1',
      now() + interval '1 day', 60, null, null);
    raise exception 'позже срока — только с причиной';
  exception when raise_exception then
    if sqlerrm <> 'guard:late_reason_required' then raise; end if;
  end;
  nv := public.svc_schedule_measurement('00000000-0000-0000-0000-0000000000b1', v_m, v_ver, '00000000-0000-0000-0000-0000000000c1',
    now() + interval '1 day', 90, 'Домофон 25, 3 этаж', 'Клиент был в отъезде');
  assert nv > v_ver, 'версия выросла';
  assert (select status || '|' || is_late_scheduled || '|' || customer_name || '|' || customer_phone || '|' || address || '|' || deal_number
          from public.measurements where id = v_m)
         = 'scheduled|true|Бахыт|+77024445566|мкр. Самал, 5|' || (select number from public.deals where id = (select v from mw where k = 'deal')),
         'шапка из сделки и клиента';
  assert (select s.code from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.id = (select v from mw where k = 'deal'))
         = 'measurement_scheduled', 'сделка — «Замер назначен»';
  begin
    perform public.svc_schedule_measurement('00000000-0000-0000-0000-0000000000b1', v_m, v_ver, '00000000-0000-0000-0000-0000000000c1',
      now() + interval '2 day', 60, null, 'Клиент был в отъезде');
    raise exception 'устаревшая версия';
  exception when raise_exception then
    if sqlerrm <> 'version_conflict' then raise; end if;
  end;
end $$;

-- ── бланк по дверям ──
do $$
declare
  v_m uuid := (select v from mw where k = 'm');
  v_ver int := (select version from public.measurements where id = (select v from mw where k = 'm'));
  nv int;
begin
  -- база не принимает непонятное: неизвестное открывание, лишнее поле, цвет у шпона
  begin
    perform public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000c1', v_m, v_ver, '{}', '[{"opening":"up"}]');
    raise exception 'неизвестное открывание';
  exception when check_violation then null;
  end;
  begin
    perform public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000c1', v_m, v_ver, '{}', '[{"width_mm":800,"price":1}]');
    raise exception 'лишнее поле';
  exception when check_violation then null;
  end;
  begin
    perform public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000c1', v_m, v_ver, '{}', '[{"edge":"veneer","edge_color":"gold"}]');
    raise exception 'цвет — только у алюминиевой кромки';
  exception when check_violation then null;
  end;
  begin
    perform public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000c1', v_m, v_ver, '{}', '[{"width_mm":80.5}]');
    raise exception 'размер — целые миллиметры';
  exception when check_violation then null;
  end;
  -- бланк v2: высота — только у фрамуги, ширина — только у наличника, створок одна или две, старый ключ добора не принимается
  begin
    perform public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000c1', v_m, v_ver, '{}', '[{"transom":"none","transom_height_mm":300}]');
    raise exception 'высота — только у фрамуги';
  exception when check_violation then null;
  end;
  begin
    perform public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000c1', v_m, v_ver, '{}', '[{"casing":"none","casing_width_mm":100}]');
    raise exception 'ширина — только у наличника';
  exception when check_violation then null;
  end;
  begin
    perform public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000c1', v_m, v_ver, '{}', '[{"leaves":3}]');
    raise exception 'створок — одна или две';
  exception when check_violation then null;
  end;
  begin
    perform public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000c1', v_m, v_ver, '{}', '[{"extension_mm":120}]');
    raise exception 'старый ключ добора не принимается';
  exception when check_violation then null;
  end;

  nv := public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000c1', v_m, v_ver,
    jsonb_build_object('form_date', (now() at time zone 'Asia/Almaty')::date, 'production_term_days', 25, 'installation_required', true),
    '[{"room":"Спальня","width_mm":800,"height_mm":2100,"ceiling_mm":2800,"opening":"left_in","leaves":1,"transom":"none",
       "extension_left_mm":120,"extension_top_mm":120,"extension_right_mm":120,"casing":"both_sides","casing_width_mm":100,"hinges":3,"handle":true,"mechanism":true,"thumbturn":false,"cylinder":false,"edge":"aluminum",
       "edge_color":"black","coatings":["primer"],"code":"RAL 9003"},
      {"room":"Ванная","width_mm":700,"height_mm":2100,"opening":null}]');
  assert nv > v_ver, 'бланк сохранён';
  assert (select doors_count from public.measurements where id = v_m) = 2, 'кол-во дверей = строк бланка';
  update mw set n = nv where k = 'm';

  -- у второй двери нет открывания → «Замер выполнен» нельзя
  begin
    perform public.svc_complete_measurement('00000000-0000-0000-0000-0000000000c1', v_m, nv);
    raise exception 'не все двери заполнены';
  exception when raise_exception then
    if sqlerrm <> 'guard:door_incomplete' then raise; end if;
  end;
  nv := public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000c1', v_m, nv, '{}',
    '[{"room":"Спальня","width_mm":800,"height_mm":2100,"opening":"left_in","leaves":2,"transom":"one_sided","transom_height_mm":1000,
       "extension_left_mm":280,"extension_top_mm":280,"extension_right_mm":300,"casing":"one_side","casing_width_mm":100,
       "hinges":3,"edge":"aluminum","edge_color":"black","coatings":["primer"]},
      {"room":"Ванная","width_mm":700,"height_mm":2100,"opening":"right_out","coatings":["mirror","paint"]}]');
  update mw set n = nv where k = 'm';
end $$;

-- ── «Замер выполнен» ──
do $$
declare
  v_m uuid := (select v from mw where k = 'm');
  v_deal uuid := (select v from mw where k = 'deal');
  d record;
begin
  perform public.svc_complete_measurement('00000000-0000-0000-0000-0000000000c1', v_m, (select n from mw where k = 'm'));
  assert (select status from public.measurements where id = v_m) = 'done', 'выполнен';
  select dd.*, s.code into d from public.deals dd join public.pipeline_stages s on s.id = dd.stage_id where dd.id = v_deal;
  assert d.code = 'measured' and d.doors_count = 2 and d.production_term_days = 25 and d.installation_required, 'данные бланка — в сделке, этап «Замер выполнен»';
  assert exists (select 1 from public.notes where deal_id = v_deal and kind = 'system' and body like 'Замер выполнен: 2 двери%'), 'заметка в ленте';
  -- выполненный бланк заморожен
  begin
    perform public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000a1', v_m, (select version from public.measurements where id = v_m), '{}', '[]');
    raise exception 'выполненный бланк не меняется';
  exception when raise_exception then
    if sqlerrm <> 'measurement_locked' then raise; end if;
  end;
  begin
    update public.measurements set doors = '[]' where id = v_m;
    raise exception 'и в обход функций тоже';
  exception when raise_exception then
    if sqlerrm <> 'measurement_locked' then raise; end if;
  end;
end $$;

-- ── новый замер вручную и отмена ──
do $$
declare
  v_deal uuid := (select v from mw where k = 'deal');
  v_id uuid;
begin
  v_id := public.svc_create_measurement('00000000-0000-0000-0000-0000000000b1', v_deal);
  begin
    perform public.svc_create_measurement('00000000-0000-0000-0000-0000000000b1', v_deal);
    raise exception 'один активный замер на сделку';
  exception when raise_exception then
    if sqlerrm <> 'guard:measurement_exists' then raise; end if;
  end;
  begin
    perform public.svc_cancel_measurement('00000000-0000-0000-0000-0000000000b1', v_id, 1, '');
    raise exception 'отмена — с причиной';
  exception when raise_exception then
    if sqlerrm <> 'guard:cancel_reason_required' then raise; end if;
  end;
  perform public.svc_cancel_measurement('00000000-0000-0000-0000-0000000000b1', v_id, 1, 'Клиент передумал');
  assert (select status from public.measurements where id = v_id) = 'cancelled', 'отменён';
end $$;

do $$ begin perform set_config('request.headers', '', false); end $$;
reset role;

-- ── права: замерщик видит свой назначенный/выполненный замер с бланком, менеджер — все ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select jsonb_array_length(doors) from public.measurements where id = (select v from mw where k = 'm')) = 2, 'замерщик видит свой бланк';
  assert (select count(*) from public.measurements where status = 'pending') = 0, 'ожидающие назначения замерщику не видны';
  begin
    perform public.svc_save_measurement_form('00000000-0000-0000-0000-0000000000c1', (select v from mw where k = 'm'), 1, '{}', '[]');
    raise exception 'бланк сохраняет только сервер';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'measurements: ok' as result;
