-- КП: номер под замком сделки, суммы со скидкой, неизменность КП, прайс (цена меняется, код — нет),
-- права: менеджер продаж видит прайс и КП своих сделок, цех — ничего, замерщик — ничего.
-- Данные: a1 (руководитель), e8 (менеджер продаж), e7 (цех), c1 (замерщик).

-- e7 и e8 заводит тест ERP (023); без ERP (ветка сервера) — здесь же, теми же значениями
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e7', 'erp-workshop@test.kz'),
  ('00000000-0000-0000-0000-0000000000e8', 'erp-sales@test.kz')
on conflict (id) do nothing;
insert into public.profiles (id, full_name, email, role, active, team) values
  ('00000000-0000-0000-0000-0000000000e7', 'Цеховой', 'erp-workshop@test.kz', 'manager', true, 'workshop'),
  ('00000000-0000-0000-0000-0000000000e8', 'Продажник ERP', 'erp-sales@test.kz', 'manager', true, 'sales')
on conflict (id) do nothing;

create temp table xq (k text primary key, v text);
grant all on xq to authenticated, service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000e8"}', false);
end $$;

do $$
declare
  v_e8 uuid := '00000000-0000-0000-0000-0000000000e8';
  v_pipe uuid := (select id from public.pipelines where code = 'sales');
  v_new uuid;
  v_contact uuid;
  v_deal uuid;
  v_file1 uuid;
  v_file2 uuid;
  v_q1 uuid;
  v_q2 uuid;
  v_rule uuid;
  v_lines jsonb := '[{"kind":"door","spec":{"coating":"eco","leaves":1,"widthMm":800,"heightMm":2100,"options":[],"hinges":3,"room":null,"note":null},"qty":2,"price":"225000.00"},
                     {"kind":"item","name":"Фурнитура","details":[],"size":null,"qty":2,"unit":"set","price":"44000.00","code":"hw.hinges.3"}]';
begin
  select id into v_new from public.pipeline_stages where pipeline_id = v_pipe and code = 'new';
  insert into public.contacts (full_name, phone_e164) values ('Клиент КП', '+77019990024') returning id into v_contact;
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id, doors_count) values (v_contact, v_e8, v_pipe, v_new, 2) returning id into v_deal;
  insert into xq values ('deal', v_deal::text);
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, filename, note, uploaded_by, kind)
  values (v_deal, 'deal/' || v_deal || '/kp1.pdf', 'application/pdf', 1000, 'DEMO_KP_1.pdf', 'КП № 1', v_e8, 'quote') returning id into v_file1;
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, filename, note, uploaded_by, kind)
  values (v_deal, 'deal/' || v_deal || '/kp2.pdf', 'application/pdf', 1000, 'DEMO_KP_2.pdf', 'КП № 2', v_e8, 'quote') returning id into v_file2;
  insert into xq values ('file1', v_file1::text);
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, filename, note, uploaded_by)
  values (v_deal, 'deal/' || v_deal || '/photo.jpg', 'image/jpeg', 1000, 'photo.jpg', 'Фото проёма', v_e8);

  -- сумма позиций проверяется базой; обычный файл сделки для КП не годится
  begin
    perform public.svc_create_quote(v_e8, v_deal, 1, v_lines, 10, 1, null, null, v_file1);
    raise exception 'неверная сумма прошла';
  exception when others then
    assert sqlerrm = 'guard:quote_total', 'сумма: ' || sqlerrm;
  end;
  begin
    perform public.svc_create_quote(v_e8, v_deal, 1, v_lines, 10, 538000, null, null, (select id from public.deal_files where deal_id = v_deal and kind = 'upload' limit 1));
    raise exception 'не-файл КП прошёл';
  exception when others then
    assert sqlerrm = 'guard:quote_file', 'файл: ' || sqlerrm;
  end;

  -- прайс на месте
  assert (select count(*) from public.quote_price_rules where active) >= 60, 'прайс заполнен';
  assert (select price from public.quote_price_rules where code = 'door.1.eco.2100') = 203000, 'цена экошпон до 2100';

  -- первое КП: номер 1, скидка 10 % от 538 000 = 53 800
  v_q1 := public.svc_create_quote(v_e8, v_deal, 1, v_lines, 10, 538000, null, null, v_file1);
  insert into xq values ('q1', v_q1::text);
  assert (select seq from public.quotes where id = v_q1) = 1, 'номер 1';
  assert (select discount_amount from public.quotes where id = v_q1) = 53800, 'скидка 10 %';
  assert (select total from public.quotes where id = v_q1) = 484200, 'итог со скидкой';

  -- тот же номер второй раз — отказ (номер уже занят), следующий — проходит
  begin
    perform public.svc_create_quote(v_e8, v_deal, 1, v_lines, 0, 538000, null, null, v_file2);
    raise exception 'повтор номера КП прошёл';
  exception when others then
    assert sqlerrm = 'guard:quote_seq', 'ожидался guard:quote_seq, а не ' || sqlerrm;
  end;
  v_q2 := public.svc_create_quote(v_e8, v_deal, 2, v_lines, 0, 538000, 'Примечание', (now() at time zone 'Asia/Almaty')::date + 14, v_file2);
  assert (select total from public.quotes where id = v_q2) = 538000, 'без скидки';

  -- КП неизменно и не удаляется: сервису не выданы update/delete, а триггеры стоят на случай прямого доступа
  begin
    update public.quotes set notes = 'x' where id = v_q1;
    raise exception 'КП изменено';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.quotes where id = v_q1;
    raise exception 'КП удалено';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.quote_sends;
    raise exception 'журнал отправок очищен';
  exception when insufficient_privilege then null;
  end;
  -- сумма со скидкой проверяется базой
  begin
    insert into public.quotes (deal_id, seq, lines, discount_percent, subtotal, discount_amount, total, file_id, created_by)
    values (v_deal, 3, v_lines, 10, 100, 5, 95, v_file1, v_e8);
    raise exception 'неверная скидка прошла';
  exception when check_violation or unique_violation then null;
  end;

  -- файл записанного КП: не удалить и не переподписать
  begin
    update public.deal_files set deleted_at = now(), deleted_by = v_e8 where id = v_file1;
    raise exception 'файл КП удалён';
  exception when others then
    assert sqlerrm = 'guard:quote_file', 'файл КП: ' || sqlerrm;
  end;
  begin
    update public.deal_files set note = 'другая подпись' where id = v_file1;
    raise exception 'файл КП переподписан';
  exception when others then
    assert sqlerrm = 'guard:quote_file', 'подпись КП: ' || sqlerrm;
  end;
  -- отрицательная цена — только у опции
  begin
    update public.quote_price_rules set price = -1 where code = 'door.1.eco.2100';
    raise exception 'отрицательная цена двери прошла';
  exception when check_violation then null;
  end;
  update public.quote_price_rules set price = -35000 where code = 'opt.casing_one_side.1.eco';
  update public.quote_price_rules set price = -27000 where code = 'opt.casing_one_side.1.eco';

  -- прайс: цена и подпись меняются (версия растёт), код — нет
  select id into v_rule from public.quote_price_rules where code = 'door.1.eco.2100';
  update public.quote_price_rules set price = 230000, label = 'Дверь экошпон, до 2100 мм (новая цена)' where id = v_rule;
  assert (select version from public.quote_price_rules where id = v_rule) = 2, 'версия прайса';
  begin
    update public.quote_price_rules set code = 'door.1.eco.2150' where id = v_rule;
    raise exception 'код строки прайса изменён';
  exception when others then
    assert sqlerrm = 'guard:immutable', 'прайс: ' || sqlerrm;
  end;
  begin
    delete from public.quote_price_rules where id = v_rule;
    raise exception 'строка прайса удалена';
  exception when insufficient_privilege then null;
  end;
  update public.quote_price_rules set price = 203000, label = 'Дверь экошпон, до 2100 мм' where id = v_rule;

  -- журнал: КП и правка прайса
  assert (select count(*) from public.audit_log where table_name = 'quotes' and record_id = v_q1::text) >= 1, 'КП в журнале';
  assert (select count(*) from public.audit_log where table_name = 'quote_price_rules' and record_id = v_rule::text) >= 2, 'прайс в журнале';
end $$;
reset role;

-- ── Менеджер продаж (ответственный): видит прайс и свои КП, писать не может ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e8","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
declare
  v_deal uuid := (select v::uuid from xq where k = 'deal');
begin
  assert (select count(*) from public.quote_price_rules) >= 60, 'менеджер видит прайс';
  assert (select count(*) from public.quotes where deal_id = v_deal) = 2, 'менеджер видит КП своей сделки';
  assert (select count(*) from public.deal_files where id = (select v::uuid from xq where k = 'file1')) = 1, 'менеджер видит файл КП';
  begin
    update public.quote_price_rules set price = 1 where code = 'door.1.eco.2100';
    raise exception 'менеджер правит прайс';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.quotes (deal_id, seq, lines, discount_percent, subtotal, discount_amount, total, file_id, created_by)
    values (v_deal, 9, '[]'::jsonb, 0, 0, 0, 0, gen_random_uuid(), auth.uid());
    raise exception 'менеджер пишет КП напрямую';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.svc_create_quote(auth.uid(), v_deal, 3, '[]'::jsonb, 0, 0, null, null, gen_random_uuid());
    raise exception 'svc доступна клиенту';
  exception when insufficient_privilege then null;
  end;
end $$;
-- ── Цех: ни прайса, ни КП ──
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e7","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.quote_price_rules) = 0, 'цех не видит прайс';
  assert (select count(*) from public.quotes) = 0, 'цех не видит КП';
  -- PDF КП в файлах сделки цеху тоже не виден (цены), обычные файлы — виден
  assert (select count(*) from public.deal_files where id = (select v::uuid from xq where k = 'file1')) = 0, 'цех не видит файл КП';
  assert (select count(*) from public.deal_files where deal_id = (select v::uuid from xq where k = 'deal') and kind = 'upload') = 1, 'цех видит обычный файл сделки';
end $$;
-- ── Замерщик: ничего ──
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.quote_price_rules) + (select count(*) from public.quotes) = 0, 'замерщику ничего';
end $$;
-- ── Руководитель с MFA: всё ──
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal2"}', false); end $$;
do $$
begin
  assert (select count(*) from public.quotes where deal_id = (select v::uuid from xq where k = 'deal')) = 2, 'руководитель видит КП';
end $$;
reset role;

select 'quotes: ok' as result;
