-- Скорость доски сделок. Представление deal_financials считало оплаты GROUP BY по ВСЕМ сделкам, и доска
-- (≈600 карточек) пересчитывала его для каждой карточки — 3 с на запрос. Теперь оплаты считаются по одной сделке
-- (индекс deal_payments_deal_idx); колонки и типы те же.

create or replace view public.deal_financials with (security_invoker = true) as
select
  d.id as deal_id,
  d.amount,
  d.prepayment_percent,
  pay.net_paid,
  case when d.amount is null then null else round(d.amount * d.prepayment_percent / 100, 2) end as required_prepayment,
  case when d.amount is null then null else (d.amount - pay.net_paid)::numeric(14, 2) end as remaining,
  pay.net_paid > 0 as has_prepayment
from public.deals d
cross join lateral (
  select coalesce(sum(p.amount), 0)::numeric(14, 2) as net_paid from public.deal_payments p where p.deal_id = d.id
) pay;

-- доска: открытые сделки воронки по дате смены этапа; закрытые — по дате закрытия
create index if not exists deals_board_open_idx on public.deals (pipeline_id, stage_changed_at desc) where status = 'open' and archived_at is null;
create index if not exists deals_board_closed_idx on public.deals (pipeline_id, status, closed_at desc) where status <> 'open' and archived_at is null;
create index if not exists measurements_deal_idx on public.measurements (deal_id, created_at desc);
