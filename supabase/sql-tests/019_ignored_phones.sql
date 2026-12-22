-- «Не заявки»: телефоны сотрудников и список руководителя. С таких номеров переписка и звонки не создают сделку,
-- чат не «ждёт ответа», ИИ не ставится в очередь; убрали номер — клиент снова обычный.
-- Используются данные 001–004: a1 (руководитель), b1 (менеджер), канал WhatsApp из 003.

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000a1"}', false);
end $$;

do $$
declare
  a1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  r jsonb;
  v_contact uuid;
  v_ignored uuid;
begin
  -- телефон сотрудника в профиле
  update public.profiles set phone_e164 = '+77079990001' where id = '00000000-0000-0000-0000-0000000000b1';
  -- номер поставщика в списке
  insert into public.ignored_phones (phone_e164, label, created_by) values ('+77079990002', 'Поставщик', a1) returning id into v_ignored;

  -- сотрудник пишет в WhatsApp — сделки нет, «без ответа» нет
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000009901","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990001","ts":"2026-11-09T08:00:00Z","type":"text","body":"Я на объекте","preview":"Я на объекте"}');
  assert not coalesce((r ->> 'deal_created')::boolean, false), 'сотрудник — без заявки';
  select c.id into v_contact from public.contacts c where c.phone_e164 = '+77079990001';
  assert (select is_internal from public.contacts where id = v_contact), 'контакт сотрудника внутренний';
  assert (select awaiting_reply_since is null from public.chat_threads where contact_id = v_contact), 'не «ждёт ответа»';
  assert not exists (select 1 from public.deals where contact_id = v_contact), 'сделки нет';

  -- ИИ такому чату не отвечает
  update public.ai_settings set enabled = true where id;
  perform public.svc_ai_enqueue(array(select id from public.chat_threads where contact_id = v_contact), 5);
  assert not exists (select 1 from app.ai_reply_jobs j join public.chat_threads t on t.id = j.thread_id where t.contact_id = v_contact), 'ИИ не в очереди';
  update public.ai_settings set enabled = false where id;

  -- звонок с номера поставщика (клиента ещё нет) — сделки нет
  r := public.svc_ingest_call_event('{"call_id":"1792569600.990","event":1,"ts":"2026-11-09T09:00:00Z","src_type":1,"dst_type":1,
    "client_phone":"+77079990002","client_raw":"87079990002","line":"77000000001","dedupe_key":"00000000000000000000000000009901"}');
  assert not (r ->> 'deal_created')::boolean, 'звонок поставщика — без заявки';
  assert not exists (select 1 from public.deals d join public.contacts c on c.id = d.contact_id where c.phone_e164 = '+77079990002'), 'сделки поставщика нет';

  -- клиент с этим номером, заведённый вручную, — тоже внутренний
  insert into public.contacts (full_name, phone_e164, source_channel) values ('Поставщик', '+77079990002', 'manual');
  assert (select is_internal from public.contacts where phone_e164 = '+77079990002'), 'новый контакт из списка — внутренний';

  -- обычный клиент — заявка, как раньше
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000009902","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77079990003","ts":"2026-11-09T08:05:00Z","type":"text","body":"Цена?","preview":"Цена?"}');
  assert (r ->> 'deal_created')::boolean, 'клиент — заявка';

  -- номер убрали из списка — клиент снова обычный
  update public.ignored_phones set deleted_at = now(), deleted_by = a1 where id = v_ignored;
  assert not (select is_internal from public.contacts where phone_e164 = '+77079990002'), 'убрали — снова обычный';
  update public.profiles set phone_e164 = null where id = '00000000-0000-0000-0000-0000000000b1';
  assert not (select is_internal from public.contacts where id = v_contact), 'телефон сотрудника убрали — обычный';
end $$;
reset role;

-- список видит только руководитель (с MFA); менеджер — нет и писать не может
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert (select count(*) from public.ignored_phones) = 0, 'менеджер список не видит';
  begin
    insert into public.ignored_phones (phone_e164, label, created_by) values ('+77079990009', 'x', '00000000-0000-0000-0000-0000000000b1');
    raise exception 'менеджер пишет напрямую';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'ignored phones: ok' as result;
