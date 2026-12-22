-- Тесты ядра CRM: сделки, этапы и их защита, платежи (только добавление, сторно), замер-наряд, права.
-- Используются сотрудники из 001_identity.sql (a1 — руководитель, b1 — менеджер, c1 — замерщик).

-- Сервер действует от имени менеджера b1
set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-id":"00000000-0000-0000-0000-0000000000b1","x-actor-kind":"user"}', false);
end $$;

-- ── создание сделок и контакт по телефону ──
create temp table t (k text primary key, v uuid, n bigint);
grant all on t to service_role, authenticated;

do $$
declare r record;
begin
  select * into r from public.svc_create_deal('00000000-0000-0000-0000-0000000000b1', null, 'Айгерим', '+77011234567',
    'Скрытые двери, 3 шт', 900000, 'Алматы', 'ул. Примерная 1', '00000000-0000-0000-0000-0000000000b1', 'whatsapp', 'new');
  assert r.deal_number = 1001, 'первый номер сделки — 1001';
  insert into t values ('deal1', r.deal_id, r.deal_number), ('contact1', r.contact_id, null);

  select * into r from public.svc_create_deal('00000000-0000-0000-0000-0000000000b1', null, 'Айгерим К.', '+77011234567',
    'Ещё одна дверь', null, null, null, null, 'whatsapp', 'consult');
  assert r.contact_id = (select v from t where k = 'contact1'), 'тот же телефон — тот же контакт';
  insert into t values ('deal2', r.deal_id, r.deal_number);

  assert (select status from public.deals where id = (select v from t where k = 'deal1')) = 'open', 'новая сделка открыта';
  assert (select count(*) from public.deal_stage_history where deal_id = (select v from t where k = 'deal1')) = 1, 'история: создание';
  assert (select changed_by from public.deal_stage_history where deal_id = (select v from t where k = 'deal1')) = '00000000-0000-0000-0000-0000000000b1',
    'автор в истории — из x-actor-id';

  begin
    perform public.svc_create_deal('00000000-0000-0000-0000-0000000000b1', null, 'X', null, '', null, null, null, null, 'manual', 'prepaid');
    raise exception 'нельзя создать сделку сразу в защищённом этапе';
  exception when raise_exception then
    if sqlerrm <> 'guard:invalid_stage' then raise; end if;
  end;
end $$;

-- ── защита этапов ──
do $$
declare
  v_deal uuid := (select v from t where k = 'deal1');
begin
  begin
    update public.deals set stage_id = (select id from public.pipeline_stages where code = 'prepaid' and pipeline_id = (select id from public.pipelines where is_default)) where id = v_deal;
    raise exception 'нельзя в «Предоплата получена» без оплаты';
  exception when raise_exception then
    if sqlerrm <> 'guard:prepayment_required' then raise; end if;
  end;
  begin
    update public.deals set stage_id = (select id from public.pipeline_stages where code = 'measured' and pipeline_id = (select id from public.pipelines where is_default)) where id = v_deal;
    raise exception 'нельзя в «Замер выполнен» без замера';
  exception when raise_exception then
    if sqlerrm <> 'guard:measurement_done_required' then raise; end if;
  end;
  begin
    update public.deals set stage_id = (select id from public.pipeline_stages where code = 'lost' and pipeline_id = (select id from public.pipelines where is_default)) where id = v_deal;
    raise exception 'отказ без причины запрещён';
  exception when raise_exception then
    if sqlerrm <> 'guard:lost_reason_required' then raise; end if;
  end;
end $$;

-- ── предоплата → замер со сроком + этап вперёд; повтор формы не дублирует ──
do $$
declare
  v_deal uuid := (select v from t where k = 'deal1');
  r record;
  m record;
begin
  select * into r from public.svc_record_payment('00000000-0000-0000-0000-0000000000b1', v_deal, 'prepayment', 630000, 'kaspi',
    date '2026-10-21', 'Предоплата 70%', 'aaaaaaaa-0000-0000-0000-000000000001');
  assert r.created and r.measurement_id is not null, 'предоплата создаёт замер';
  insert into t values ('payment1', r.payment_id, null), ('meas1', r.measurement_id, null);

  select * into m from public.measurements where id = r.measurement_id;
  assert m.status = 'pending' and m.due_on = date '2026-10-24', 'срок замера: 21.10 + 3 дня = 24.10';
  assert (select s.code from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.id = v_deal) = 'prepaid',
    'сделка в «Предоплата получена»';
  assert (select source from public.deal_stage_history where deal_id = v_deal order by id desc limit 1) = 'system', 'переход — автоматика';

  select * into r from public.svc_record_payment('00000000-0000-0000-0000-0000000000b1', v_deal, 'prepayment', 630000, 'kaspi',
    date '2026-10-21', 'Предоплата 70%', 'aaaaaaaa-0000-0000-0000-000000000001');
  assert not r.created and r.payment_id = (select v from t where k = 'payment1'), 'повтор формы — без дубля';
  assert (select count(*) from public.deal_payments where deal_id = v_deal) = 1, 'платёж один';

  -- вторая предоплата не создаёт второй замер и не двигает этап назад
  select * into r from public.svc_record_payment('00000000-0000-0000-0000-0000000000b1', v_deal, 'prepayment', 10000, 'cash',
    date '2026-10-21', null, 'aaaaaaaa-0000-0000-0000-000000000002');
  assert r.measurement_id is null, 'второй замер не создаётся';
  assert (select net_paid from public.deal_financials where deal_id = v_deal) = 640000, 'получено 640 000';
  assert (select required_prepayment from public.deal_financials where deal_id = v_deal) = 630000, 'требуемая предоплата 70%';

  begin
    perform public.svc_record_payment('00000000-0000-0000-0000-0000000000b1', v_deal, 'prepayment', 1, 'cash',
      app.biz_today() + 1, null, 'aaaaaaaa-0000-0000-0000-000000000003');
    raise exception 'платёж будущей датой запрещён';
  exception when raise_exception then
    if sqlerrm <> 'guard:payment_in_future' then raise; end if;
  end;

  begin
    update public.deals set stage_id = (select id from public.pipeline_stages where code = 'measurement_scheduled' and pipeline_id = (select id from public.pipelines where is_default)) where id = v_deal;
    raise exception 'нельзя в «Замер назначен» без назначенного замера';
  exception when raise_exception then
    if sqlerrm <> 'guard:measurement_scheduled_required' then raise; end if;
  end;
end $$;

-- ── платежи неизменяемы; сторно ──
do $$
declare
  v_deal uuid := (select v from t where k = 'deal1');
  v_pay uuid := (select v from t where k = 'payment1');
  r record;
begin
  begin
    update public.deal_payments set amount = 1 where id = v_pay;
    raise exception 'service_role не может править платёж';
  exception when insufficient_privilege then null;
  end;

  select * into r from public.svc_reverse_payment('00000000-0000-0000-0000-0000000000a1', v_pay, 'Ошибка ввода', 'bbbbbbbb-0000-0000-0000-000000000001');
  assert (select amount from public.deal_payments where id = r.reversal_id) = -630000, 'сторно = −сумма';
  assert not r.measurement_cancelled, 'оплата ещё есть (10 000) — замер не отменён';

  begin
    perform public.svc_reverse_payment('00000000-0000-0000-0000-0000000000a1', v_pay, 'Ещё раз', 'bbbbbbbb-0000-0000-0000-000000000002');
    raise exception 'дважды сторнировать нельзя';
  exception when unique_violation then null;
  end;
  begin
    perform public.svc_reverse_payment('00000000-0000-0000-0000-0000000000a1', r.reversal_id, 'Сторно сторно', 'bbbbbbbb-0000-0000-0000-000000000003');
    raise exception 'сторно сторно запрещено';
  exception when raise_exception then
    if sqlerrm <> 'guard:invalid_reversal' then raise; end if;
  end;

  -- сторнируем оставшиеся 10 000 → оплат нет → «ожидающий» замер отменён
  select * into r from public.svc_reverse_payment('00000000-0000-0000-0000-0000000000a1',
    (select id from public.deal_payments where deal_id = v_deal and amount = 10000), 'Возврат', 'bbbbbbbb-0000-0000-0000-000000000004');
  assert r.measurement_cancelled, 'оплат не осталось — замер отменён';
  assert (select status from public.measurements where id = (select v from t where k = 'meas1')) = 'cancelled', 'статус замера';
end $$;

-- ── отмена/выполнение замера замораживают документ ──
do $$
begin
  begin
    update public.measurements set instructions = 'x' where id = (select v from t where k = 'meas1');
    raise exception 'отменённый замер не меняется';
  exception when raise_exception then
    if sqlerrm <> 'measurement_locked' then raise; end if;
  end;
end $$;

-- ── отказ и повторное открытие ──
do $$
declare
  v_deal uuid := (select v from t where k = 'deal2');
  d record;
begin
  update public.deals
  set stage_id = (select id from public.pipeline_stages where code = 'lost' and pipeline_id = (select id from public.pipelines where is_default)),
      lost_reason_id = (select id from public.lost_reasons where name = 'Дорого')
  where id = v_deal;
  select * into d from public.deals where id = v_deal;
  assert d.status = 'lost' and d.closed_at is not null, 'отказ закрывает сделку';

  update public.deals set stage_id = (select id from public.pipeline_stages where code = 'consult' and pipeline_id = (select id from public.pipelines where is_default)) where id = v_deal;
  select * into d from public.deals where id = v_deal;
  assert d.status = 'open' and d.closed_at is null and d.lost_reason_id is null, 'повторное открытие';
  assert exists (select 1 from public.deal_events where deal_id = v_deal and kind = 'reopened'), 'событие «открыта снова»';

  update public.deals set amount = 450000 where id = v_deal;
  assert exists (select 1 from public.deal_events where deal_id = v_deal and kind = 'fields_changed' and payload ? 'amount'),
    'изменение суммы попало в ленту';
  begin
    delete from public.deals where id = v_deal;
    raise exception 'сделки не удаляются';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── этапы: системный не архивируется, этап со сделками — тоже ──
do $$
begin
  begin
    update public.pipeline_stages set archived_at = now() where code = 'prepaid' and pipeline_id = (select id from public.pipelines where is_default);
    raise exception 'системный этап не архивируется';
  exception when raise_exception then
    if sqlerrm <> 'guard:system_stage' then raise; end if;
  end;
  begin
    update public.pipeline_stages set archived_at = now() where code = 'consult' and pipeline_id = (select id from public.pipelines where is_default);
    raise exception 'этап с открытыми сделками не архивируется';
  exception when raise_exception then
    if sqlerrm <> 'guard:stage_has_deals' then raise; end if;
  end;
end $$;

do $$ begin perform set_config('request.headers', '', false); end $$;
reset role;

-- ── импорт из amoCRM: номер = ID amoCRM, исторические даты, без истории и защиты ──
do $$
declare
  v_contact uuid := (select v from t where k = 'contact1');
  v_won uuid := (select id from public.pipeline_stages where code = 'won' and pipeline_id = (select id from public.pipelines where is_default));
  v_pipeline uuid := (select id from public.pipelines where is_default);
begin
  perform set_config('app.import_mode', 'on', true);
  insert into public.deals (number, amo_id, contact_id, pipeline_id, stage_id, closed_at, source_channel)
  values (28734211, 28734211, v_contact, v_pipeline, v_won, timestamptz '2025-05-01 10:00+05', 'amo_import');
  assert (select closed_at from public.deals where number = 28734211) = timestamptz '2025-05-01 10:00+05', 'историческая дата закрытия';
  assert not exists (select 1 from public.deal_stage_history h join public.deals d on d.id = h.deal_id where d.number = 28734211),
    'импорт не пишет историю';
  begin
    insert into public.deals (amo_id, contact_id, pipeline_id, stage_id) values (11111111, v_contact, v_pipeline, v_won);
    raise exception 'номер сделки из amoCRM обязан совпадать с ID';
  exception when check_violation then null;
  end;
  perform set_config('app.import_mode', '', true);
end $$;

-- ── права чтения ──
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  -- менеджер видит свою и открытую без ответственного; закрытую из amoCRM без ответственного — нет (видна руководителю)
  assert (select count(*) from public.deals) = 2, 'менеджер видит свои и открытые без ответственного';
  assert (select count(*) from public.deal_board_items) = 2, 'доска доступна менеджеру';
  assert (select count(*) from public.deal_payments) >= 4, 'менеджер видит платежи';
  begin
    update public.deals set amount = 1;
    raise exception 'менеджер не пишет в базу напрямую';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.svc_record_payment(null, null, 'prepayment', 1, 'cash', current_date, null, gen_random_uuid());
    raise exception 'менеджер не вызывает svc_* напрямую';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.deals) = 0, 'замерщик не видит сделок';
  assert (select count(*) from public.contacts) = 0, 'замерщик не видит контактов';
  assert (select count(*) from public.deal_payments) = 0, 'замерщик не видит платежей';
  assert (select count(*) from public.deal_board_items) = 0, 'замерщик не видит доску';
  assert (select count(*) from public.measurements) = 0, 'у замерщика нет назначенных замеров';
end $$;
reset role;

set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.deals) = 0, 'руководитель без MFA не видит сделок';
end $$;
reset role;

select 'crm: ok' as result;
