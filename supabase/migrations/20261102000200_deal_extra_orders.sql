-- Дополнительные заказы внутри сделки: к дверям клиент часто докупает лестницу, мебель, перегородку.
-- Каждый доп. заказ — строка с видом, описанием и (по желанию) суммой в тенге. Сумма сделки (deals.amount) от них
-- не меняется: предоплата и статус оплаты считаются от основной суммы, а доп. заказы показываются отдельно и итогом.
-- Удаление — мягкое (видно в журнале, кто и когда убрал), запись — только сервером после проверки прав.

create table public.deal_extra_orders (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals (id) on delete restrict,
  kind text not null check (kind in ('stairs', 'furniture', 'partition', 'other')),
  description text not null check (char_length(btrim(description)) between 1 and 1000),
  amount numeric(14, 2) check (amount is null or amount >= 0),
  currency text not null default 'KZT' check (currency = 'KZT'),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id),
  check ((deleted_at is null) = (deleted_by is null))
);

create index deal_extra_orders_deal_idx on public.deal_extra_orders (deal_id, created_at) where deleted_at is null;

-- к какой сделке и кем создан — не меняется; удалённый доп. заказ не возвращается и не правится
create or replace function app.tg_deal_extra_orders_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.deal_id <> old.deal_id or new.created_by <> old.created_by or new.created_at <> old.created_at or new.currency <> old.currency then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  if old.deleted_at is not null then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create trigger deal_extra_orders_guard before update on public.deal_extra_orders
  for each row execute function app.tg_deal_extra_orders_guard();
create trigger deal_extra_orders_touch before update on public.deal_extra_orders
  for each row execute function app.tg_touch_updated_at();
create trigger deal_extra_orders_version before update on public.deal_extra_orders
  for each row execute function app.tg_bump_version();
create trigger deal_extra_orders_no_delete before delete on public.deal_extra_orders
  for each row execute function app.tg_no_delete();
create trigger deal_extra_orders_audit after insert or update on public.deal_extra_orders
  for each row execute function app.tg_audit();

alter table public.deal_extra_orders enable row level security;
revoke all on public.deal_extra_orders from public, anon, authenticated, service_role;
grant select on public.deal_extra_orders to authenticated;
grant select, insert, update on public.deal_extra_orders to service_role;

-- видит тот, кто видит саму сделку (RLS сделок), и только неудалённые
create policy deal_extra_orders_select on public.deal_extra_orders for select to authenticated
  using (
    (select app.effective_role()) in ('admin', 'manager')
    and deleted_at is null
    and exists (select 1 from public.deals d where d.id = deal_id)
  );
