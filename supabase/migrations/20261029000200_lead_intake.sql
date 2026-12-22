-- Новые заявки — как в amoCRM.
--  • Заявка из WhatsApp и с сайта сразу получает ответственного: менеджеры по кругу (в amoCRM так и было:
--    Нурсултан → Рауан → Диана). Кто в круге — галочка «Получает новые заявки» в «Команде».
--  • Сделка со входящего звонка — тому, кто взял трубку; пропущенный от нового номера — следующему по кругу.
--  • Ответственному — уведомление в колокольчик.
--  • Заявки с сайта (Tilda и калькулятор) — через вебхук, без amoCRM.

alter table public.settings add column auto_assign_leads boolean not null default true;
alter table public.profiles add column auto_assign boolean not null default false;
-- менеджеры, на которых amoCRM раздавал заявки
update public.profiles set auto_assign = true where amo_user_id in (11788826, 13044330, 13520970);

-- кому досталась последняя заявка: отдельно от профилей, чтобы не засорять журнал изменений
create table app.lead_rotation (
  profile_id uuid primary key references public.profiles (id),
  last_assigned_at timestamptz not null
);
alter table app.lead_rotation enable row level security;
revoke all on app.lead_rotation from public, anon, authenticated;
grant select, insert, update on app.lead_rotation to service_role;

-- Следующий по кругу: тот, кто дольше всех не получал заявку. null — круг выключен или пуст (заявку берут вручную).
create or replace function app.next_lead_owner() returns uuid
language plpgsql set search_path = '' as $$
declare
  v_id uuid;
begin
  if not coalesce((select s.auto_assign_leads from public.settings s where s.id), false) then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('lead_rotation', 0));
  select p.id into v_id
  from public.profiles p
  left join app.lead_rotation r on r.profile_id = p.id
  where p.active and p.auto_assign and p.role in ('admin', 'manager') and p.team = 'sales'
  order by r.last_assigned_at nulls first, p.full_name, p.id
  limit 1;
  if v_id is null then
    return null;
  end if;
  insert into app.lead_rotation (profile_id, last_assigned_at) values (v_id, clock_timestamp())
  on conflict (profile_id) do update set last_assigned_at = excluded.last_assigned_at;
  return v_id;
end
$$;

-- ── Переписка: новая сделка сразу с ответственным ──
create or replace function app.chat_create_deal(p_contact_id uuid, p_channel_id uuid, p_at timestamptz, p_chat_type text)
returns table (deal_id uuid, deal_number bigint)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  v_pipeline_id uuid;
  v_stage_id uuid;
  v_id uuid;
  v_number bigint;
begin
  select p.id into v_pipeline_id from public.pipelines p where p.is_default and p.archived_at is null;
  select s.id into v_stage_id from public.pipeline_stages s where s.pipeline_id = v_pipeline_id and s.code = 'new';
  perform set_config('app.stage_source', 'system', true);
  insert into public.deals (contact_id, pipeline_id, stage_id, source_channel, channel_id, first_touch_at, owner_id)
  values (p_contact_id, v_pipeline_id, v_stage_id, app.chat_source(p_chat_type), p_channel_id, p_at, app.next_lead_owner())
  returning id, number into v_id, v_number;
  perform set_config('app.stage_source', '', true);
  return query select v_id, v_number;
end
$$;

-- ── Звонок: сделка, созданная звонком, — тому, кто ответил; пропущенный — следующему по кругу ──
-- Срабатывает внутри svc_ingest_call_event до проверки «пропущенный → задача Перезвонить», поэтому задача
-- достаётся уже назначенному менеджеру.
create or replace function app.tg_calls_deal_owner() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_owner uuid;
begin
  if not new.deal_created or new.deal_id is null then
    return null;
  end if;
  if new.employee_id is not null and old.employee_id is null then
    select p.id into v_owner from public.profiles p where p.id = new.employee_id and p.active and p.role in ('admin', 'manager');
  end if;
  if v_owner is null and new.status = 'ended' and old.status <> 'ended'
     and exists (select 1 from public.deals d where d.id = new.deal_id and d.owner_id is null and d.status = 'open' and d.archived_at is null) then
    v_owner := app.next_lead_owner();
  end if;
  if v_owner is not null then
    update public.deals set owner_id = v_owner
    where id = new.deal_id and owner_id is null and status = 'open' and archived_at is null;
  end if;
  return null;
end
$$;

create trigger calls_deal_owner after update of employee_id, status on public.calls
  for each row execute function app.tg_calls_deal_owner();

-- ── Уведомление ответственному: новая заявка или сделку передали ──
create or replace function app.tg_deals_owner_notify() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_actor uuid := app.actor_id();
  v_new_lead boolean;
  v_contact text;
begin
  if app.is_import() or new.owner_id is null or new.owner_id is not distinct from v_actor
     or (tg_op = 'UPDATE' and new.owner_id is not distinct from old.owner_id) then
    return null;
  end if;
  -- взял сам («Взять в работу») — не уведомляем; назначил робот — «новая заявка»; передал коллега — «передали»
  v_new_lead := v_actor is null;
  select nullif(c.full_name, '') into v_contact from public.contacts c where c.id = new.contact_id;
  perform app.notify(
    new.owner_id,
    case when v_new_lead then 'lead_assigned' else 'deal_reassigned' end,
    new.id,
    case when v_new_lead then format('Новая заявка: сделка №%s', new.number) else format('Вам передали сделку №%s', new.number) end,
    coalesce(v_contact, nullif(new.title, '')),
    format('/deals/%s', new.number),
    format('own:%s:%s:%s', new.id, new.owner_id, extract(epoch from now())::bigint)
  );
  return null;
end
$$;

create trigger deals_owner_notify after insert or update of owner_id on public.deals
  for each row execute function app.tg_deals_owner_notify();

-- ── Заявки с сайта ──
-- Журнал входящих заявок: повтор той же отправки (Tilda повторяет при ошибке) отсекается ключом.
create table public.site_leads (
  id uuid primary key default gen_random_uuid(),
  dedupe_key text not null unique check (char_length(dedupe_key) = 64),
  received_at timestamptz not null default now(),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  contact_id uuid references public.contacts (id),
  deal_id uuid references public.deals (id),
  deal_created boolean not null default false
);
create index site_leads_received_idx on public.site_leads (received_at desc);
alter table public.site_leads enable row level security;
revoke all on public.site_leads from public, anon, authenticated, service_role;
grant select, insert, update on public.site_leads to service_role;

-- p собирает и проверяет сервер (lib/site-leads/normalize.ts):
-- {dedupe_key, name, phone (E.164 | null), email, title, details, payload}
-- Клиент — по телефону; открытая сделка клиента — заявка дописывается в неё, иначе новая сделка «Новая заявка».
create or replace function public.svc_ingest_site_lead(p jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_id uuid;
  v_phone text := nullif(p ->> 'phone', '');
  v_email text := left(nullif(btrim(p ->> 'email'), ''), 254);
  v_name text := left(coalesce(btrim(p ->> 'name'), ''), 120);
  v_contact uuid;
  v_deal uuid;
  v_number bigint;
  v_owner uuid;
  v_created boolean := false;
  v_pipeline_id uuid;
  v_stage_id uuid;
begin
  if v_phone is null and v_email is null then
    raise exception 'invalid' using errcode = 'P0001';
  end if;

  insert into public.site_leads (dedupe_key, payload)
  values (p ->> 'dedupe_key', coalesce(p -> 'payload', '{}'::jsonb))
  on conflict (dedupe_key) do nothing
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('status', 'duplicate');
  end if;

  if v_phone is not null then
    perform pg_advisory_xact_lock(hashtextextended('contact_phone:' || v_phone, 0));
    v_contact := app.contact_by_phone(v_phone);
  end if;
  if v_contact is null then
    insert into public.contacts (full_name, phone_e164, email, source_channel)
    values (v_name, v_phone, v_email, 'website')
    returning id into v_contact;
  elsif v_name <> '' then
    update public.contacts set full_name = v_name where id = v_contact and full_name = '';
  end if;

  select d.id, d.number, d.owner_id into v_deal, v_number, v_owner
  from public.deals d
  where d.contact_id = v_contact and d.status = 'open' and d.archived_at is null
  order by d.updated_at desc
  limit 1;

  if v_deal is null then
    select pp.id into v_pipeline_id from public.pipelines pp where pp.is_default and pp.archived_at is null;
    select s.id into v_stage_id from public.pipeline_stages s where s.pipeline_id = v_pipeline_id and s.code = 'new';
    perform set_config('app.stage_source', 'system', true);
    insert into public.deals (contact_id, pipeline_id, stage_id, source_channel, first_touch_at, title, owner_id)
    values (v_contact, v_pipeline_id, v_stage_id, 'website', now(), left(coalesce(p ->> 'title', ''), 160), app.next_lead_owner())
    returning id, number into v_deal, v_number;
    perform set_config('app.stage_source', '', true);
    v_created := true;
  elsif v_owner is not null then
    perform app.notify(v_owner, 'site_lead_repeat', v_deal, format('Повторная заявка с сайта: сделка №%s', v_number),
      nullif(v_name, ''), format('/deals/%s', v_number), format('slr:%s', v_id));
  end if;

  insert into public.notes (deal_id, contact_id, kind, body)
  values (v_deal, v_contact, 'system', left(coalesce(nullif(p ->> 'details', ''), 'Заявка с сайта'), 10000));

  update public.site_leads set contact_id = v_contact, deal_id = v_deal, deal_created = v_created where id = v_id;
  return jsonb_build_object('status', 'created', 'deal_id', v_deal, 'deal_number', v_number, 'deal_created', v_created);
end
$$;

revoke all on function public.svc_ingest_site_lead(jsonb) from public, anon, authenticated;
grant execute on function public.svc_ingest_site_lead(jsonb) to service_role;
