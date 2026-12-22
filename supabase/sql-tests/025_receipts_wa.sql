-- 18.11: цвет кромки «шампань»; чеки к оплатам и договор в сделке (цех их не видит); чаты компании для
-- wa.demo-crm.example — все чаты любому сотруднику, «прочитано» — своё.
-- Используются данные 001–017: a1 (руководитель), b1, b2 (менеджеры), b3 (цех), c1 (замерщик), чат из 003.

create temp table rc (k text primary key, v uuid);
grant all on rc to authenticated, service_role;

-- ── кромка «шампань» ──
do $$
begin
  assert app.valid_measurement_doors('[{"edge": "aluminum", "edge_color": "champagne"}]'), 'шампань у алюминиевой кромки';
  assert not app.valid_measurement_doors('[{"edge": "veneer", "edge_color": "champagne"}]'), 'у шпона цвета нет';
  assert not app.valid_measurement_doors('[{"edge": "aluminum", "edge_color": "silver"}]'), 'неизвестный цвет';
end $$;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false);
end $$;

do $$
declare
  a1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  b1 constant uuid := '00000000-0000-0000-0000-0000000000b1';
  v record;
  v_deal uuid;
  v_other uuid;
  v_pay uuid;
  v_rev uuid;
  v_file uuid;
begin
  select * into v from public.svc_create_deal(a1, null, 'Чек Тест', '+77010000401', null, null, null, null, b1, 'manual', 'new');
  v_deal := v.deal_id;
  select * into v from public.svc_create_deal(a1, null, 'Другая', '+77010000402', null, null, null, null, b1, 'manual', 'new');
  v_other := v.deal_id;
  update public.deals set amount = 200000 where id in (v_deal, v_other);
  select payment_id into v_pay from public.svc_record_payment(b1, v_deal, 'prepayment', 100000, 'kaspi',
    (now() at time zone 'Asia/Almaty')::date, null, 'dddddddd-0000-4000-8000-000000025001');
  assert (select needs_receipt from public.deal_payments where id = v_pay), 'новая оплата ждёт чек';
  assert (select receipts_missing from public.deal_board_items where id = v_deal) = 1, 'на карточке — «нет чека»';

  -- чек — только к оплате этой же сделки
  begin
    insert into public.deal_files (deal_id, storage_path, mime, size_bytes, kind, payment_id, uploaded_by)
    values (v_other, 'deal/x/receipt-wrong.jpg', 'image/jpeg', 100, 'receipt', v_pay, b1);
    raise exception 'чек к чужой оплате';
  exception when raise_exception then
    if sqlerrm <> 'guard:receipt_payment' then raise; end if;
  end;
  begin
    insert into public.deal_files (deal_id, storage_path, mime, size_bytes, kind, uploaded_by)
    values (v_deal, 'deal/x/receipt-nopay.jpg', 'image/jpeg', 100, 'receipt', b1);
    raise exception 'чек без оплаты';
  exception when check_violation then null;
  end;

  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, kind, payment_id, uploaded_by)
  values (v_deal, 'deal/x/receipt-1.jpg', 'image/jpeg', 100, 'receipt', v_pay, b1) returning id into v_file;
  assert (select receipts_missing from public.deal_board_items where id = v_deal) = 0, 'чек прикреплён — предупреждения нет';
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, kind, uploaded_by)
  values (v_deal, 'deal/x/contract-1.jpg', 'image/jpeg', 100, 'contract', b1);
  insert into rc values ('deal', v_deal), ('receipt', v_file);

  -- вид файла и оплата не меняются
  begin
    update public.deal_files set kind = 'upload', payment_id = null where id = v_file;
    raise exception 'чек стал обычным файлом';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;

  -- чек удалили — предупреждение вернулось; сторнированная оплата чек не ждёт
  update public.deal_files set deleted_at = now(), deleted_by = b1 where id = v_file;
  assert (select receipts_missing from public.deal_board_items where id = v_deal) = 1, 'чек удалён — снова «нет чека»';
  perform public.svc_reverse_payment(a1, v_pay, 'ошибка суммы', 'dddddddd-0000-4000-8000-000000025002');
  assert (select receipts_missing from public.deal_board_items where id = v_deal) = 0, 'сторно — чек не нужен';
  select id into v_rev from public.deal_payments where reverses_payment_id = v_pay;
  assert not (select needs_receipt from public.deal_payments where id = v_rev), 'сторно чек не ждёт';
end $$;
reset role;

-- менеджер, который ведёт сделку, видит чек и договор; цех — сделку видит, а чек и договор (там суммы) — нет
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.deal_files where deal_id = (select v from rc where k = 'deal') and kind = 'contract') = 1, 'менеджер видит договор';
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b3","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert exists (select 1 from public.deals where id = (select v from rc where k = 'deal')), 'цех видит сделку';
  assert not exists (select 1 from public.deal_files where deal_id = (select v from rc where k = 'deal') and kind in ('receipt', 'contract')), 'цех не видит чек и договор';
  begin
    perform public.svc_wa_thread_list('00000000-0000-0000-0000-0000000000b3');
    raise exception 'сотрудник вызывает служебную функцию';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- ── чаты компании (wa.demo-crm.example): любому сотруднику — все чаты, «прочитано» — своё; замерщику — ничего ──
set role service_role;
do $$
declare
  b1 constant uuid := '00000000-0000-0000-0000-0000000000b1';
  b2 constant uuid := '00000000-0000-0000-0000-0000000000b2';
  c1 constant uuid := '00000000-0000-0000-0000-0000000000c1';
  v_thread uuid;
begin
  assert (select count(*) from public.svc_wa_thread_list(b2)) = (select count(*) from public.chat_threads), 'менеджер видит все чаты компании';
  assert (select count(*) from public.svc_wa_thread_list(c1)) = 0, 'замерщику — ничего';
  select t.id into v_thread from public.chat_threads t where t.last_inbound_received_at is not null limit 1;
  perform public.svc_mark_chat_thread_read(b1, v_thread);
  assert not (select unread from public.svc_wa_thread_list(b1) where id = v_thread), 'b1 прочитал';
  assert (select unread from public.svc_wa_thread_list(b2) where id = v_thread), 'у b2 — всё ещё не прочитан';
end $$;
reset role;

select 'receipts and wa: ok' as result;
