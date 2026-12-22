-- Поступления по сделке: реестр, только добавление. Это не бухгалтерия (её можно выгружать в 1С позже).
-- Знак суммы: предоплата и доплата — плюс, возврат — минус, сторно = −сумма исходной записи.

create table public.deal_payments (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals (id) on delete restrict,
  kind public.payment_kind not null,
  amount numeric(14, 2) not null check (amount <> 0),
  currency char(3) not null default 'KZT' check (currency = 'KZT'),
  method public.payment_method not null,
  paid_on date not null,
  comment text check (char_length(comment) <= 500),
  reverses_payment_id uuid unique references public.deal_payments (id),
  idempotency_key uuid not null unique,
  source text not null default 'manual' check (source in ('manual', 'amo_import')),
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  import_ref text unique check (char_length(import_ref) <= 80),
  check ((kind in ('prepayment', 'balance') and amount > 0) or (kind = 'refund' and amount < 0) or kind = 'reversal'),
  check ((kind = 'reversal') = (reverses_payment_id is not null)),
  check (kind <> 'reversal' or comment is not null)
);

create index deal_payments_deal_idx on public.deal_payments (deal_id, created_at);

create trigger deal_payments_append_only before update or delete on public.deal_payments
  for each row execute function app.tg_append_only();
create trigger deal_payments_no_truncate before truncate on public.deal_payments
  for each statement execute function app.tg_append_only();

-- Проверки при записи: дата не в будущем, сторно ровно на сумму исходной записи той же сделки, сторно не сторнируется.
create or replace function app.tg_deal_payments_validate() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_orig record;
begin
  if new.paid_on > app.biz_today() then
    raise exception 'guard:payment_in_future' using errcode = 'P0001';
  end if;
  if new.paid_on < date '2015-01-01' then
    raise exception 'guard:payment_too_old' using errcode = 'P0001';
  end if;
  if new.kind = 'reversal' then
    select p.deal_id, p.kind, p.amount into v_orig from public.deal_payments p where p.id = new.reverses_payment_id;
    if not found or v_orig.deal_id <> new.deal_id or v_orig.kind = 'reversal' or new.amount <> -v_orig.amount then
      raise exception 'guard:invalid_reversal' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;

create trigger deal_payments_validate before insert on public.deal_payments
  for each row execute function app.tg_deal_payments_validate();
create trigger deal_payments_audit after insert on public.deal_payments
  for each row execute function app.tg_audit();
