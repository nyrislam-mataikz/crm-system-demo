-- КП отправлено клиенту → сумма КП сделки и этап «Коммерческое отправлено» (30.11):
--  • сумма отправленного КП становится deals.offer_amount; сделка с «Новой заявки» переходит в «Коммерческое отправлено»;
--  • сделку, ушедшую дальше «Коммерческого», назад не двигаем; закрытую — не трогаем.
-- Данные: e8 (менеджер продаж из 024), любой чат из 003.

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000e8"}', false);
end $$;

do $$
declare
  v_e8 uuid := '00000000-0000-0000-0000-0000000000e8';
  v_pipe uuid := (select id from public.pipelines where code = 'sales');
  v_thread uuid := (select id from public.chat_threads order by created_at limit 1);
  v_contact uuid;
  v_deal uuid;
  v_deal2 uuid;
  v_file uuid;
  v_file2 uuid;
  v_q uuid;
  v_q2 uuid;
  v_lines jsonb := '[{"kind":"item","name":"Арка","details":[],"size":null,"qty":2,"unit":"pcs","price":"300000.00","code":null}]';
begin
  assert v_thread is not null, 'есть чат для журнала отправок';
  insert into public.contacts (full_name, phone_e164) values ('Клиент КП 31', '+77019990031') returning id into v_contact;

  -- 1) новая заявка → КП отправлено → «Коммерческое отправлено» с суммой КП
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id)
  values (v_contact, v_e8, v_pipe, (select id from public.pipeline_stages where pipeline_id = v_pipe and code = 'new'))
  returning id into v_deal;
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, filename, note, uploaded_by, kind)
  values (v_deal, 'deal/' || v_deal || '/kp1.pdf', 'application/pdf', 1000, 'DEMO_KP_1.pdf', 'КП № 1', v_e8, 'quote') returning id into v_file;
  v_q := public.svc_create_quote(v_e8, v_deal, 1, v_lines, 10, 600000, null, null, v_file);
  assert (select offer_amount from public.deals where id = v_deal) is null, 'составленное КП сумму не ставит — только отправленное';
  insert into public.quote_sends (quote_id, thread_id, sent_by) values (v_q, v_thread, v_e8);
  assert (select offer_amount from public.deals where id = v_deal) = 540000, 'сумма КП — итог со скидкой';
  assert (select s.code from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.id = v_deal) = 'commercial',
    'сделка перешла в «Коммерческое отправлено»';
  assert (select source from public.deal_stage_history where deal_id = v_deal order by changed_at desc, id desc limit 1) = 'system',
    'переход — от системы';

  -- 2) сделка уже дальше («Назначен замер» недоступен без замера — берём «Ждём предоплату») → этап не меняется, сумма — да
  insert into public.deals (contact_id, owner_id, pipeline_id, stage_id)
  values (v_contact, v_e8, v_pipe, (select id from public.pipeline_stages where pipeline_id = v_pipe and code = 'awaiting_prepayment'))
  returning id into v_deal2;
  insert into public.deal_files (deal_id, storage_path, mime, size_bytes, filename, note, uploaded_by, kind)
  values (v_deal2, 'deal/' || v_deal2 || '/kp1.pdf', 'application/pdf', 1000, 'DEMO_KP_1.pdf', 'КП № 1', v_e8, 'quote') returning id into v_file2;
  v_q2 := public.svc_create_quote(v_e8, v_deal2, 1, v_lines, 0, 600000, null, null, v_file2);
  insert into public.quote_sends (quote_id, thread_id, sent_by) values (v_q2, v_thread, v_e8);
  assert (select s.code from public.deals d join public.pipeline_stages s on s.id = d.stage_id where d.id = v_deal2) = 'awaiting_prepayment',
    'ушедшую дальше сделку назад не двигаем';
  assert (select offer_amount from public.deals where id = v_deal2) = 600000, 'сумма КП обновилась';

  -- 3) закрытая сделка: повторная отправка ничего не меняет
  update public.deals set stage_id = (select id from public.pipeline_stages where pipeline_id = v_pipe and code = 'lost'),
                          lost_reason_id = (select id from public.lost_reasons order by name limit 1)
  where id = v_deal2;
  update public.deals set offer_amount = 1 where id = v_deal2;
  insert into public.quote_sends (quote_id, thread_id, sent_by) values (v_q2, v_thread, v_e8);
  assert (select offer_amount from public.deals where id = v_deal2) = 1, 'закрытую сделку не трогаем';
  assert (select status from public.deals where id = v_deal2) = 'lost', 'закрытая остаётся закрытой';
end $$;

reset role;
select 'quote sent → offer amount: ok' as result;
