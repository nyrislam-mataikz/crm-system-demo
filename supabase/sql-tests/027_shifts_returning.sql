-- Повторный клиент (21.11): «Отказ» → та же сделка снова в работе у того же менеджера; «Завершено» → повторный заказ
-- тому же менеджеру; прежний уволен — по кругу. Журнал полученных лидов (lead_assignments): новые заявки — да,
-- повторные — «returning», передача руководителем и свои ручные сделки — нет.
-- Используются данные 001–026: a1 (руководитель), b1 и f1 (менеджеры), канал WhatsApp из 003.

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000f9', 'fired@test.kz');
insert into public.profiles (id, full_name, email, role, active, team) values
  ('00000000-0000-0000-0000-0000000000f9', 'Уволенный', 'fired@test.kz', 'manager', false, 'sales');
update public.settings set auto_assign_leads = true, work_days = '{1,2,3,4,5,6,7}';
update public.profiles set auto_assign = (id in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1'));
-- на смене b1 и f1, вовремя; счётчики круга за сегодня обнулены
update public.shift_days set ended_at = now() where ended_at is null;
insert into public.shift_days (profile_id, day, started_at, late) values
  ('00000000-0000-0000-0000-0000000000b1', (now() at time zone 'Asia/Almaty')::date, now() - interval '1 minute', false),
  ('00000000-0000-0000-0000-0000000000f1', (now() at time zone 'Asia/Almaty')::date, now() - interval '1 minute', false)
on conflict (profile_id, day) do update set ended_at = null, late = false;
update app.lead_rotation set day = null, day_count = 0;

create temp table rt (k text primary key, v uuid);
grant all on rt to service_role;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"webhook"}', false);
end $$;

-- ── новый клиент → новая сделка по кругу, в журнале лидов «rotation» ──
do $$
declare
  r jsonb;
  d record;
begin
  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000002701","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77075552701","ts":"2026-11-21T05:00:00Z","type":"text","body":"Здравствуйте","preview":"Здравствуйте",
    "contact":{"name":"Повторный"}}');
  assert (r ->> 'deal_created')::boolean, 'новая сделка';
  select * into d from public.deals where id = (r ->> 'deal_id')::uuid;
  assert d.owner_id in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1'), 'ответственный по кругу';
  insert into rt values ('deal', d.id), ('owner', d.owner_id);
  assert (select count(*) from public.lead_assignments a where a.deal_id = d.id and a.profile_id = d.owner_id and a.via = 'rotation') = 1,
    'в журнале лидов — по кругу';
  assert (select day_count from app.lead_rotation where profile_id = d.owner_id) = 1, 'круг посчитал заявку';
end $$;

-- ── «Отказ» → клиент написал снова → та же сделка снова в работе у того же менеджера ──
do $$
declare
  v_deal uuid := (select v from rt where k = 'deal');
  v_owner uuid := (select v from rt where k = 'owner');
  r jsonb;
  d record;
begin
  perform set_config('app.actor_id', v_owner::text, true);
  update public.deals
  set stage_id = (select id from public.pipeline_stages where code = 'lost' and pipeline_id = (select id from public.pipelines where is_default)),
      lost_reason_id = (select id from public.lost_reasons where name = 'Дорого')
  where id = v_deal;
  perform set_config('app.actor_id', '', true);
  assert (select status from public.deals where id = v_deal) = 'lost', 'отказ';

  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000002702","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77075552701","ts":"2026-11-21T06:00:00Z","type":"text","body":"Я снова","preview":"Я снова"}');
  assert (r ->> 'deal_id')::uuid = v_deal, 'та же сделка, новой нет';
  select dd.*, s.code as stage_code into d from public.deals dd join public.pipeline_stages s on s.id = dd.stage_id where dd.id = v_deal;
  assert d.status = 'open' and d.stage_code = 'new' and d.lost_reason_id is null and d.closed_at is null, 'снова в работе, этап «Новая заявка»';
  assert d.owner_id = v_owner, 'у того же менеджера';
  assert (select count(*) from public.deals where contact_id = d.contact_id) = 1, 'одна сделка у клиента';
  assert exists (select 1 from public.notifications where user_id = v_owner and deal_id = v_deal and kind = 'deal_returned'), 'менеджеру — «клиент вернулся»';
  assert exists (select 1 from public.notes where deal_id = v_deal and kind = 'system' and body like 'Клиент снова обратился%'), 'в ленте — отметка';
  assert exists (select 1 from public.deal_events where deal_id = v_deal and kind = 'reopened'), 'событие «открыта снова»';
  assert (select count(*) from public.lead_assignments where deal_id = v_deal) = 1, 'повторное обращение — не новый лид';
  assert (select day_count from app.lead_rotation where profile_id = v_owner) = 1, 'и круг не двигает';
end $$;

-- ── «Завершено» → повторный заказ тому же менеджеру (прошлая сделка и её выручка не трогаются) ──
do $$
declare
  v_contact uuid;
  v_won uuid;
  r jsonb;
  d record;
begin
  reset role;
  insert into public.contacts (full_name, phone_e164, source_channel) values ('Купил', '+77075552702', 'whatsapp') returning id into v_contact;
  insert into public.deals (contact_id, pipeline_id, stage_id, source_channel, owner_id)
  values (v_contact, (select id from public.pipelines where is_default),
          (select id from public.pipeline_stages where code = 'won' and pipeline_id = (select id from public.pipelines where is_default)),
          'whatsapp', '00000000-0000-0000-0000-0000000000f1')
  returning id into v_won;
  set role service_role;

  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000002703","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77075552702","ts":"2026-11-21T06:10:00Z","type":"text","body":"Ещё двери","preview":"Ещё двери"}');
  select * into d from public.deals where id = (r ->> 'deal_id')::uuid;
  assert d.id <> v_won and d.repeat_of = v_won and d.status = 'open', 'новая сделка — повторный заказ';
  assert d.owner_id = '00000000-0000-0000-0000-0000000000f1', 'тому же менеджеру';
  assert (select status from public.deals where id = v_won) = 'won', 'прошлая осталась завершённой';
  assert (select via from public.lead_assignments where deal_id = d.id) = 'returning', 'в журнале — повторный, не новый лид';
  assert exists (select 1 from public.notifications where user_id = '00000000-0000-0000-0000-0000000000f1' and deal_id = d.id and kind = 'deal_returned'),
    'менеджеру — «повторный заказ»';
end $$;

-- ── прежний менеджер уволен → «Отказ» возвращается в работу, но по кругу (это уже лид нового менеджера) ──
do $$
declare
  v_contact uuid;
  v_lost uuid;
  r jsonb;
  d record;
begin
  reset role;
  insert into public.contacts (full_name, phone_e164, source_channel) values ('Ушёл', '+77075552703', 'whatsapp') returning id into v_contact;
  insert into public.deals (contact_id, pipeline_id, stage_id, source_channel, owner_id, lost_reason_id)
  values (v_contact, (select id from public.pipelines where is_default),
          (select id from public.pipeline_stages where code = 'lost' and pipeline_id = (select id from public.pipelines where is_default)),
          'whatsapp', '00000000-0000-0000-0000-0000000000f9', (select id from public.lost_reasons where name = 'Дорого'))
  returning id into v_lost;
  set role service_role;

  r := public.svc_ingest_chat_message('{"external_id":"bbbbbbbb-0000-4000-8000-000000002704","channel_external_id":"aaaaaaaa-0000-4000-8000-000000000001",
    "chat_type":"whatsapp","chat_id":"77075552703","ts":"2026-11-21T06:20:00Z","type":"text","body":"Ау","preview":"Ау"}');
  select * into d from public.deals where id = (r ->> 'deal_id')::uuid;
  assert d.id = v_lost and d.status = 'open', 'та же сделка снова в работе';
  assert d.owner_id in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1'), 'по кругу';
  assert (select via from public.lead_assignments where deal_id = d.id and profile_id = d.owner_id) = 'rotation', 'в журнале — лид нового менеджера';
  assert exists (select 1 from public.notifications where user_id = d.owner_id and deal_id = d.id and kind = 'lead_assigned'), '«Новая заявка»';
end $$;

-- ── заявка с сайта от клиента с «Отказом» → та же сделка ──
do $$
declare
  v_deal uuid := (select v from rt where k = 'deal');
  r jsonb;
begin
  perform set_config('app.actor_id', (select v from rt where k = 'owner')::text, true);
  update public.deals
  set stage_id = (select id from public.pipeline_stages where code = 'lost' and pipeline_id = (select id from public.pipelines where is_default)),
      lost_reason_id = (select id from public.lost_reasons where name = 'Дорого')
  where id = v_deal;
  perform set_config('app.actor_id', '', true);
  r := public.svc_ingest_site_lead(jsonb_build_object('dedupe_key', repeat('e', 64), 'name', 'Повторный', 'phone', '+77075552701', 'details', 'С сайта'));
  assert (r ->> 'deal_id')::uuid = v_deal and (select status from public.deals where id = v_deal) = 'open', 'с сайта — та же сделка снова в работе';
end $$;

-- ── не новый лид: руководитель передал сделку; менеджер сам завёл сделку ──
do $$
declare
  v_deal uuid := (select v from rt where k = 'deal');
  v_other uuid := case when (select v from rt where k = 'owner') = '00000000-0000-0000-0000-0000000000b1'
                       then '00000000-0000-0000-0000-0000000000f1'::uuid else '00000000-0000-0000-0000-0000000000b1'::uuid end;
  v record;
begin
  perform set_config('app.actor_id', '00000000-0000-0000-0000-0000000000a1', true);
  update public.deals set owner_id = v_other where id = v_deal;
  assert (select count(*) from public.lead_assignments where deal_id = v_deal) = 1, 'передача — не новый лид';
  select * into v from public.svc_create_deal('00000000-0000-0000-0000-0000000000b1', null, 'Сам завёл', '+77075552704', null, null, null, null,
    '00000000-0000-0000-0000-0000000000b1', 'manual', 'new');
  assert not exists (select 1 from public.lead_assignments where deal_id = v.deal_id), 'своя ручная сделка — не лид';
end $$;
reset role;

-- журнал лидов: менеджер видит только свои строки и писать не может
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert not exists (select 1 from public.lead_assignments where profile_id <> '00000000-0000-0000-0000-0000000000b1'), 'чужие строки не видны';
  begin
    insert into public.lead_assignments (deal_id, profile_id, via) values ((select v from rt where k = 'deal'), '00000000-0000-0000-0000-0000000000b1', 'manual');
    raise exception 'менеджер пишет в журнал лидов';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

update public.profiles set auto_assign = false where id in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1');
update public.shift_days set ended_at = now() where ended_at is null;

select 'shifts and returning clients: ok' as result;
