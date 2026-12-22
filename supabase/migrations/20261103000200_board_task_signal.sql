-- Метка задач на карточке доски (как в amoCRM): «Нет задач», «Задача просрочена», «Задача сегодня», «Задача ДД.ММ».
-- Представление доски получает ближайший срок открытой задачи сделки и сколько открытых задач всего.

create index if not exists tasks_deal_open_due_idx on public.tasks (deal_id, due_at) where status = 'open';

-- новые колонки — в конец (create or replace view не меняет порядок существующих)
create or replace view public.deal_board_items with (security_invoker = true) as
select
  d.id,
  d.number,
  d.title,
  d.pipeline_id,
  d.stage_id,
  d.status,
  d.owner_id,
  o.full_name as owner_name,
  d.amount,
  d.currency,
  d.source_channel,
  d.stage_changed_at,
  d.created_at,
  d.updated_at,
  d.closed_at,
  d.archived_at,
  d.version,
  c.id as contact_id,
  c.full_name as contact_name,
  c.phone_e164 as contact_phone,
  f.net_paid,
  f.required_prepayment,
  m.id as measurement_id,
  m.status as measurement_status,
  m.due_on as measurement_due_on,
  m.scheduled_start as measurement_start,
  d.contract_number,
  t.next_task_at,
  coalesce(t.open_tasks, 0) as open_tasks
from public.deals d
join public.contacts c on c.id = d.contact_id
left join public.profiles o on o.id = d.owner_id
left join public.deal_financials f on f.deal_id = d.id
left join lateral (
  select mm.id, mm.status, mm.due_on, mm.scheduled_start
  from public.measurements mm
  where mm.deal_id = d.id and mm.status in ('pending', 'scheduled')
  order by mm.created_at desc
  limit 1
) m on true
left join lateral (
  select min(tt.due_at) as next_task_at, count(*)::int as open_tasks
  from public.tasks tt
  where tt.deal_id = d.id and tt.status = 'open'
) t on true;
