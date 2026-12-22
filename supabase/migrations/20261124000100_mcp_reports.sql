-- Отчёты руководителей через ИИ (MCP, 24.11.2026): только чтение, без телефонов, адресов и текстов переписки клиентов.
--  • Схема mcp — представления для отчётов: сделки, оплаты, звонки, замеры, задачи, история этапов, активность чатов,
--    сотрудники, этапы. Имена клиентов видны (решение заказчика), телефоны/почта/адреса/тексты сообщений и заметок — нет;
--    в свободном тексте (название сделки, задачи, комментарий к отказу) длинные цифры (номера телефонов) скрыты.
--  • Роль mcp_reader: читает только эти представления (их владелец обходит RLS), транзакции по умолчанию только
--    на чтение, не больше 15 секунд на запрос, не больше 5 подключений. Пароль роли задаёт сервер (deploy/bin/mcp-setup.sh),
--    в миграции его нет.
--  • Ключи доступа руководителей — app.mcp_tokens (хранится только sha256 ключа), каждый запрос — в app.mcp_audit.
--    Проверка ключа и запись в журнал — только через функции mcp.auth / mcp.log_call.

create schema if not exists mcp;
revoke all on schema mcp from public;
comment on schema mcp is 'Отчёты руководителей через ИИ (MCP): только чтение, без контактов клиентов.';

-- телефоны и номера карт в свободном тексте (10 цифр и больше, с пробелами, скобками, дефисами) → «***»;
-- суммы и номера сделок короче — остаются
create or replace function mcp.mask_digits(p text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(p, '\+?\d(?:[\s()-]*\d){9,}', '***', 'g')
$$;

create or replace view mcp.staff as
select p.id, p.full_name, p.role::text as role, p.team, p.active, p.sipuni_ext as phone_line
from public.profiles p;
comment on view mcp.staff is 'Сотрудники: роль (admin — руководитель, manager — менеджер, measurer — замерщик), отдел (sales — продажи, workshop — цех), внутренняя линия Sipuni.';

create or replace view mcp.stages as
select pl.code as pipeline_code, pl.name as pipeline, s.id as stage_id, s.code as stage_code, s.name as stage, s.kind, s.sort,
       s.archived_at is not null as archived
from public.pipeline_stages s join public.pipelines pl on pl.id = s.pipeline_id;
comment on view mcp.stages is 'Этапы воронок «Продажи» (sales) и «Цех» (workshop); kind: open — в работе, won — успешно, lost — отказ.';

create or replace view mcp.lost_reasons as
select r.id, r.name, r.archived_at is not null as archived from public.lost_reasons r;
comment on view mcp.lost_reasons is 'Причины отказа.';

create or replace view mcp.deals as
select d.id, d.number, mcp.mask_digits(d.title) as title, pl.code as pipeline_code, pl.name as pipeline, s.code as stage_code,
       s.name as stage, d.status, d.amount, d.currency, d.prepayment_percent, pay.net_paid,
       case when d.amount is null then null else round(d.amount * d.prepayment_percent / 100, 2) end as required_prepayment,
       d.owner_id, o.full_name as owner, d.source_channel::text as source, d.city, d.doors_count, d.installation_required,
       d.production_term_days, d.contract_number is not null as has_contract, lr.name as lost_reason,
       mcp.mask_digits(d.lost_comment) as lost_comment, c.id as client_id, c.full_name as client_name, c.is_company,
       d.first_touch_at, d.created_at, d.stage_changed_at, d.closed_at, d.archived_at is not null as archived,
       d.imported_at is not null as imported_from_amo, d.merged_into_id is not null as merged
from public.deals d
join public.pipelines pl on pl.id = d.pipeline_id
join public.pipeline_stages s on s.id = d.stage_id
join public.contacts c on c.id = d.contact_id
left join public.profiles o on o.id = d.owner_id
left join public.lost_reasons lr on lr.id = d.lost_reason_id
-- не через public.deal_financials: то представление проверяет права читающего (security_invoker), а mcp_reader прав на таблицы нет
cross join lateral (
  select coalesce(sum(p.amount), 0)::numeric(14, 2) as net_paid from public.deal_payments p where p.deal_id = d.id
) pay;
comment on view mcp.deals is 'Сделки. status: open/won/lost. amount — сумма сделки, net_paid — оплачено (за вычетом возвратов). source — канал заявки. archived — в архиве (обычно не считать). imported_from_amo — перенесена из amoCRM (до 22.10.2026). Время — timestamptz, бизнес-время — Asia/Almaty.';

create or replace view mcp.payments as
select p.id, p.deal_id, d.number as deal_number, p.kind::text as kind, p.amount, p.currency, p.method, p.paid_on, p.source,
       p.reverses_payment_id is not null as is_reversal, cb.full_name as recorded_by, p.created_at
from public.deal_payments p
join public.deals d on d.id = p.deal_id
left join public.profiles cb on cb.id = p.created_by;
comment on view mcp.payments is 'Оплаты по сделкам: kind prepayment — предоплата, balance — доплата, refund — возврат (отрицательная сумма), reversal — сторно (отменяет ошибочную). paid_on — дата оплаты.';

create or replace view mcp.extra_orders as
select x.id, x.deal_id, d.number as deal_number, x.kind, x.amount, x.currency, x.created_at
from public.deal_extra_orders x join public.deals d on d.id = x.deal_id
where x.deleted_at is null;
comment on view mcp.extra_orders is 'Дополнительные заказы по сделкам (сверх основной суммы).';

create or replace view mcp.calls as
select c.id, c.direction, c.status, c.result, c.origin, c.started_at, c.answered_at, c.ended_at, c.talk_seconds,
       extract(epoch from (c.ended_at - c.started_at))::int as total_seconds, c.employee_id, e.full_name as employee,
       c.employee_ext as phone_line, c.deal_id, d.number as deal_number, c.deal_created as created_new_deal,
       c.recording_status = 'stored' as has_recording
from public.calls c
left join public.profiles e on e.id = c.employee_id
left join public.deals d on d.id = c.deal_id;
comment on view mcp.calls is 'Звонки через Sipuni: direction in — входящий, out — исходящий; result answered/missed/no_answer и т. п.; talk_seconds — длительность разговора. Номера клиентов не показываются.';

create or replace view mcp.measurements as
select m.id, m.deal_id, d.number as deal_number, m.status, m.due_on, m.scheduled_start, m.done_at, m.cancelled_at,
       m.measurer_id, me.full_name as measurer, m.doors_count, m.city, m.is_late_scheduled, m.completed_late, m.created_at
from public.measurements m
join public.deals d on d.id = m.deal_id
left join public.profiles me on me.id = m.measurer_id;
comment on view mcp.measurements is 'Замеры: status pending — ждёт назначения, scheduled — назначен, done — выполнен, cancelled — отменён. due_on — крайний срок, scheduled_start — время визита.';

create or replace view mcp.tasks as
select t.id, t.deal_id, d.number as deal_number, t.kind, mcp.mask_digits(t.title) as title, t.status, t.due_at, t.completed_at,
       t.assignee_id, a.full_name as assignee, t.created_by is null as created_automatically, t.created_at
from public.tasks t
left join public.deals d on d.id = t.deal_id
left join public.profiles a on a.id = t.assignee_id;
comment on view mcp.tasks is 'Задачи менеджеров: status open/done/cancelled; created_automatically — поставлена системой (например, «Перезвонить» после пропущенного).';

create or replace view mcp.stage_history as
select h.id, h.deal_id, d.number as deal_number, fs.name as from_stage, ts.name as to_stage, ts.kind as to_kind,
       h.changed_at, cb.full_name as changed_by, h.source
from public.deal_stage_history h
join public.deals d on d.id = h.deal_id
left join public.pipeline_stages fs on fs.id = h.from_stage_id
left join public.pipeline_stages ts on ts.id = h.to_stage_id
left join public.profiles cb on cb.id = h.changed_by;
comment on view mcp.stage_history is 'История смены этапов сделок (воронка продаж/цеха).';

create or replace view mcp.chat_threads as
select t.id, t.chat_type, t.deal_id, d.number as deal_number, c.full_name as client_name, t.last_inbound_at, t.last_outbound_at,
       t.last_message_at, t.awaiting_reply_since, t.created_at
from public.chat_threads t
left join public.deals d on d.id = t.deal_id
left join public.contacts c on c.id = t.contact_id;
comment on view mcp.chat_threads is 'Переписки (WhatsApp и др.): когда клиент писал последним, когда ответили, awaiting_reply_since — ждёт ответа с этого времени. Тексты сообщений недоступны.';

create or replace view mcp.chat_messages as
select m.id, m.thread_id, d.number as deal_number, m.direction, m.origin, m.type, m.status, m.msg_timestamp,
       s.full_name as sent_by
from public.chat_messages m
left join public.deals d on d.id = m.deal_id
left join public.profiles s on s.id = m.sender_id
where m.duplicate_of is null and m.deleted_at is null;
comment on view mcp.chat_messages is 'Сообщения без текста: direction in — от клиента, out — от компании; origin crm — отправлено из CRM, app_echo — с телефона, ai — ИИ-помощник; sent_by — сотрудник. Для скорости ответа, нагрузки и активности.';

-- ── доступ ──
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'mcp_reader') then
    create role mcp_reader nologin noinherit;
  end if;
end $$;
grant usage on schema mcp to mcp_reader;
grant select on all tables in schema mcp to mcp_reader;
grant execute on function mcp.mask_digits(text) to mcp_reader;
alter role mcp_reader set default_transaction_read_only = on;
alter role mcp_reader set statement_timeout = '15s';
alter role mcp_reader set idle_in_transaction_session_timeout = '30s';
alter role mcp_reader set search_path = mcp, pg_catalog;
alter role mcp_reader connection limit 5;

-- ── ключи руководителей и журнал запросов ──
create table app.mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete restrict,
  label text not null check (char_length(label) between 1 and 80),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz
);
comment on table app.mcp_tokens is 'Ключи доступа руководителей к отчётам через ИИ (MCP). Хранится только sha256 ключа.';
alter table app.mcp_tokens enable row level security;
revoke all on app.mcp_tokens from public, anon, authenticated, service_role;
create trigger mcp_tokens_audit after insert or update on app.mcp_tokens for each row execute function app.tg_audit();

create table app.mcp_audit (
  id bigint generated always as identity primary key,
  token_id uuid not null references app.mcp_tokens (id),
  at timestamptz not null default now(),
  tool text not null check (char_length(tool) <= 60),
  detail text check (char_length(detail) <= 4000),
  rows int,
  ms int,
  ok boolean not null
);
comment on table app.mcp_audit is 'Журнал запросов к отчётам через ИИ: кто (ключ), когда, какой инструмент и запрос.';
create index mcp_audit_at_idx on app.mcp_audit (at desc);
alter table app.mcp_audit enable row level security;
revoke all on app.mcp_audit from public, anon, authenticated, service_role;

-- Ключ действителен: не отозван, не истёк, владелец — действующий руководитель. Отмечает «последнее использование».
create or replace function mcp.auth(p_token_hash text) returns table (token_id uuid, profile_id uuid, full_name text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  return query
  update app.mcp_tokens t set last_used_at = now()
  from public.profiles p
  where t.token_hash = p_token_hash and t.revoked_at is null and (t.expires_at is null or t.expires_at > now())
    and p.id = t.profile_id and p.active and p.role = 'admin'
  returning t.id, p.id, p.full_name;
end
$$;
revoke all on function mcp.auth(text) from public;
grant execute on function mcp.auth(text) to mcp_reader;

create or replace function mcp.log_call(p_token_id uuid, p_tool text, p_detail text, p_rows int, p_ms int, p_ok boolean) returns void
language sql security definer set search_path = '' as $$
  insert into app.mcp_audit (token_id, tool, detail, rows, ms, ok)
  select p_token_id, left(p_tool, 60), left(p_detail, 4000), p_rows, p_ms, p_ok
  where exists (select 1 from app.mcp_tokens t where t.id = p_token_id and t.revoked_at is null)
$$;
revoke all on function mcp.log_call(uuid, text, text, int, int, boolean) from public;
grant execute on function mcp.log_call(uuid, text, text, int, int, boolean) to mcp_reader;
