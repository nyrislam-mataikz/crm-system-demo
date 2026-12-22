-- Объединение сделок по второму номеру (13.11): мама написала (сделка у b1), сын позвонил (сделка у b2) — b1 вписывает
-- номер сына, сделка сына со всем, что в ней было, переезжает в сделку мамы, b2 получает уведомление.
-- Используются данные 001–017: a1 (руководитель), b1, b2 (менеджеры), канал WhatsApp из 003.

create temp table mg (k text primary key, v uuid);
grant all on mg to authenticated, service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false);
end $$;

do $$
declare
  a1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  b1 constant uuid := '00000000-0000-0000-0000-0000000000b1';
  b2 constant uuid := '00000000-0000-0000-0000-0000000000b2';
  ch constant text := 'aaaaaaaa-0000-4000-8000-000000000001';
  ts text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  v record;
  r jsonb;
  v_mom uuid; v_mom_c uuid; v_son uuid; v_son_c uuid; v_paid uuid; v_thread uuid; v_task uuid; v_note uuid;
begin
  select * into v from public.svc_create_deal(a1, null, 'Мама', '+77010000201', null, null, null, null, b1, 'manual', 'new');
  v_mom := v.deal_id; v_mom_c := v.contact_id;
  select * into v from public.svc_create_deal(a1, null, 'Сын', '+77010000202', null, null, null, null, b2, 'manual', 'new');
  v_son := v.deal_id; v_son_c := v.contact_id;
  insert into mg values ('mom', v_mom), ('son', v_son), ('mom_c', v_mom_c), ('son_c', v_son_c);
  -- в сделке сына: переписка в WhatsApp, заметка, задача b2
  r := public.svc_ingest_chat_message(jsonb_build_object('external_id', 'cccccccc-0000-4000-8000-000000021001', 'channel_external_id', ch,
    'chat_type', 'whatsapp', 'chat_id', '77010000202', 'ts', ts, 'type', 'text', 'body', 'Здравствуйте, я по двери', 'preview', 'x'));
  select id into v_thread from public.chat_threads where chat_type = 'whatsapp' and chat_id = '77010000202';
  assert (select deal_id from public.chat_threads where id = v_thread) = v_son, 'чат сына — в его сделке';
  insert into public.notes (deal_id, body, author_id) values (v_son, 'Сын хочет белую дверь', b2) returning id into v_note;
  insert into public.tasks (deal_id, assignee_id, title, due_at, created_by) values (v_son, b2, 'Перезвонить сыну', now() + interval '1 day', b2)
  returning id into v_task;
  -- круг: b2 только что получил заявку (последний), b1 — раньше
  insert into app.lead_rotation (profile_id, last_assigned_at) values (b1, now() - interval '1 hour'), (b2, now())
  on conflict (profile_id) do update set last_assigned_at = excluded.last_assigned_at;

  -- 1. что будет: номер сына — его открытая сделка у b2
  r := public.svc_merge_preview(v_mom, '+77010000202');
  assert r ->> 'kind' = 'merge', 'номер другого клиента — объединение: ' || r::text;
  assert jsonb_array_length(r -> 'deals') = 1 and (r -> 'deals' -> 0 ->> 'owner_id')::uuid = b2, 'сделка сына у b2';
  assert r -> 'deals' -> 0 ->> 'blocked' is null, 'объединить можно';
  assert public.svc_merge_preview(v_mom, '+77010000201') ->> 'kind' = 'same', 'свой номер — тот же клиент';
  assert public.svc_merge_preview(v_mom, '+77010000299') ->> 'kind' = 'new', 'номера нет в CRM';

  -- 2. пока менеджер думал, ответственный сменился — отказ, окно покажется заново
  begin
    perform public.svc_merge_deal_phone(b1, v_mom, '+77010000202', jsonb_build_array(jsonb_build_object('id', v_son, 'owner_id', b1)));
    raise exception 'объединил устаревшее';
  exception when raise_exception then
    if sqlerrm <> 'guard:merge_changed' then raise; end if;
  end;

  -- 3. объединение
  r := public.svc_merge_deal_phone(b1, v_mom, '+77010000202', jsonb_build_array(jsonb_build_object('id', v_son, 'owner_id', b2)));
  assert r ->> 'kind' = 'merged' and (r -> 'merged' ->> 0)::bigint = (select number from public.deals where id = v_son), 'объединено: ' || r::text;
  assert (select archived_at is not null and merged_into_id = v_mom and owner_id = b1 and not shared from public.deals where id = v_son),
    'сделка сына в архиве, объединена, у b1';
  assert (select merged_into_id from public.contacts where id = v_son_c) = v_mom_c, 'клиент-сын влился в маму';
  assert (select '+77010000202' = any (phones_extra) from public.contacts where id = v_mom_c), 'номер сына — второй номер мамы';
  assert (select contact_id = v_mom_c and deal_id = v_mom from public.chat_threads where id = v_thread), 'чат сына — у мамы, в её сделке';
  assert (select deal_id from public.notes where id = v_note) = v_mom, 'заметка переехала';
  assert (select deal_id = v_mom and assignee_id = b1 from public.tasks where id = v_task), 'задача переехала к b1';
  assert (select body from public.notes where id = v_note) = 'Сын хочет белую дверь', 'заметка не изменилась';
  assert exists (select 1 from public.notifications where user_id = b2 and kind = 'deal_merged' and deal_id = v_son), 'b2 узнал';
  assert not exists (select 1 from public.notifications where user_id = b1 and kind = 'deal_reassigned' and deal_id = v_son), 'b1 «вам передали» не получил';
  assert exists (select 1 from public.deal_events where deal_id = v_mom and kind = 'merged'), 'в истории сделки мамы';
  assert exists (select 1 from public.deal_events where deal_id = v_son and kind = 'merged_into'), 'в истории сделки сына';
  assert (select last_assigned_at from app.lead_rotation where profile_id = b2) < (select last_assigned_at from app.lead_rotation where profile_id = b1),
    'b2 получит следующую заявку вне очереди';

  -- 4. сын снова пишет — сообщение в сделке мамы, новая сделка не создаётся
  r := public.svc_ingest_chat_message(jsonb_build_object('external_id', 'cccccccc-0000-4000-8000-000000021002', 'channel_external_id', ch,
    'chat_type', 'whatsapp', 'chat_id', '77010000202', 'ts', ts, 'type', 'text', 'body', 'Когда замер?', 'preview', 'x'));
  assert (select deal_id from public.chat_messages where external_id = 'cccccccc-0000-4000-8000-000000021002') = v_mom, 'новое сообщение сына — в сделке мамы';
  assert (select count(*) from public.deals where contact_id in (v_mom_c, v_son_c) and status = 'open' and archived_at is null) = 1, 'новой сделки нет';
  -- и из нового чата с его номера (другой мессенджер) — тоже к маме
  assert app.contact_by_phone('+77010000202') = v_mom_c, 'номер сына ведёт к маме';

  -- 5. тот же номер ещё раз — уже у этого клиента
  begin
    perform public.svc_merge_deal_phone(b1, v_mom, '+77010000202', '[]');
    raise exception 'объединил с самим собой';
  exception when raise_exception then
    if sqlerrm <> 'guard:merge_same_client' then raise; end if;
  end;

  -- 6. нового номера в CRM нет — просто второй номер клиента
  r := public.svc_merge_deal_phone(b1, v_mom, '+77010000299', '[]');
  assert r ->> 'kind' = 'added', 'номер добавлен';
  assert (select '+77010000299' = any (phones_extra) from public.contacts where id = v_mom_c), 'третий номер у мамы';
  assert exists (select 1 from public.deal_events where deal_id = v_mom and kind = 'phone_added'), 'в истории';

  -- 7. сделку с оплатой объединить нельзя (деньги не переносим)
  select * into v from public.svc_create_deal(a1, null, 'Оплатил', '+77010000203', null, null, null, null, b2, 'manual', 'new');
  v_paid := v.deal_id;
  update public.deals set amount = 100000 where id = v_paid;
  perform public.svc_record_payment(b2, v_paid, 'prepayment', 50000, 'cash', (now() at time zone 'Asia/Almaty')::date, null,
    'cccccccc-0000-4000-8000-000000021099');
  r := public.svc_merge_preview(v_mom, '+77010000203');
  assert r -> 'deals' -> 0 ->> 'blocked' = 'payments', 'в окне видно, что мешает';
  begin
    perform public.svc_merge_deal_phone(b1, v_mom, '+77010000203', jsonb_build_array(jsonb_build_object('id', v_paid, 'owner_id', b2)));
    raise exception 'объединил сделку с оплатой';
  exception when raise_exception then
    if sqlerrm <> 'guard:merge_has_payments' then raise; end if;
  end;
  assert (select merged_into_id from public.contacts where id = v.contact_id) is null, 'ничего не поменялось';

  -- 8. номер сотрудника (из списка «Не клиенты») — не номер клиента
  insert into public.ignored_phones (phone_e164, label, created_by) values ('+77010000298', 'Склад', a1);
  assert public.svc_merge_preview(v_mom, '+77010000298') ->> 'kind' = 'internal', 'номер склада';
  begin
    perform public.svc_merge_deal_phone(b1, v_mom, '+77010000298', '[]');
    raise exception 'добавил номер склада';
  exception when raise_exception then
    if sqlerrm <> 'guard:merge_internal' then raise; end if;
  end;
end $$;
reset role;

-- менеджер сам вызвать объединение не может (только сервер, после проверки прав на сделку)
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  begin
    perform public.svc_merge_deal_phone('00000000-0000-0000-0000-0000000000b1', (select v from mg where k = 'mom'), '+77010000202', '[]');
    raise exception 'менеджер вызывает служебную функцию';
  exception when insufficient_privilege then null;
  end;
  -- объединённую сделку прежний ответственный больше не видит
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated","aal":"aal1"}', false);
  assert not exists (select 1 from public.deals where id = (select v from mg where k = 'son')), 'b2 не видит объединённую сделку';
  assert not exists (select 1 from public.deals where id = (select v from mg where k = 'mom')), 'и сделку мамы';
end $$;
reset role;

-- вне объединения записи сделки по-прежнему не переезжают
do $$
begin
  begin
    update public.notes set deal_id = (select v from mg where k = 'son') where deal_id = (select v from mg where k = 'mom');
    raise exception 'заметка переехала без объединения';
  exception when raise_exception then
    if sqlerrm <> 'append_only' then raise; end if;
  end;
end $$;

select 'deal merge: ok' as result;
