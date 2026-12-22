-- Представления для чтения. Все — security_invoker: действуют права и RLS того, кто читает.

-- Финансы сделки: получено (нетто), требуемая предоплата, остаток.
create view public.deal_financials with (security_invoker = true) as
select
  d.id as deal_id,
  d.amount,
  d.prepayment_percent,
  coalesce(sum(p.amount), 0)::numeric(14, 2) as net_paid,
  case when d.amount is null then null else round(d.amount * d.prepayment_percent / 100, 2) end as required_prepayment,
  case when d.amount is null then null else (d.amount - coalesce(sum(p.amount), 0))::numeric(14, 2) end as remaining,
  coalesce(sum(p.amount), 0) > 0 as has_prepayment
from public.deals d
left join public.deal_payments p on p.deal_id = d.id
group by d.id;

-- Карточки на доске: всё, что нужно для колонки канбана, одним запросом.
create view public.deal_board_items with (security_invoker = true) as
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
  m.scheduled_start as measurement_start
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
) m on true;
