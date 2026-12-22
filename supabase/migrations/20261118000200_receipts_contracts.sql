-- Чеки об оплате и договор в сделке (решение заказчика 18.11).
--  • Чек — фото или файл, прикреплённый к конкретной оплате: по нему потом видно, что клиент действительно заплатил.
--    Новая оплата (предоплата, доплата), внесённая менеджером, «ждёт чек»: пока чек не прикреплён, в сделке и на её
--    карточке горит предупреждение. Оплаты, внесённые до этого обновления и перенесённые из amoCRM, чек не ждут.
--  • Договор — файл или фото договора с пометкой «Договор».
--  • В чеках и договоре — суммы, поэтому цех (он не видит цен, 16.11) их не видит.
-- Это обычные файлы сделки (deal_files): то же хранилище, те же правила удаления (мягкое, видно в журнале).

-- кто видит деньги: руководитель с подтверждённым входом и менеджеры продаж; цех — нет (как seesMoney в приложении)
create or replace function app.sees_money() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
             when p.role = 'admin' then coalesce((select auth.jwt()) ->> 'aal', 'aal1') = 'aal2'
             when p.role = 'manager' then p.team <> 'workshop'
             else false
           end
    from public.profiles p
    where p.id = (select auth.uid()) and p.active
  ), false)
$$;
revoke all on function app.sees_money() from public;
grant execute on function app.sees_money() to authenticated, service_role;

-- ── Файл сделки: обычный (upload), чек к оплате (receipt) или договор (contract) ──
-- Колонку kind вводит и «КП» (файл КП — quote; ещё не выложено): «if not exists» и общий список значений — чтобы обе
-- миграции сходились в любом порядке.
alter table public.deal_files add column if not exists kind text not null default 'upload';
alter table public.deal_files drop constraint if exists deal_files_kind_check;
alter table public.deal_files add constraint deal_files_kind_check check (kind in ('upload', 'quote', 'receipt', 'contract'));
alter table public.deal_files add column payment_id uuid references public.deal_payments (id);
alter table public.deal_files add constraint deal_files_receipt_check check ((kind = 'receipt') = (payment_id is not null));
create index deal_files_payment_idx on public.deal_files (payment_id) where payment_id is not null and deleted_at is null;

-- чек — только к оплате этой же сделки (не к сторно)
create or replace function app.tg_deal_files_receipt() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.payment_id is not null and not exists (
    select 1 from public.deal_payments p where p.id = new.payment_id and p.deal_id = new.deal_id and p.kind <> 'reversal'
  ) then
    raise exception 'guard:receipt_payment' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger deal_files_receipt before insert on public.deal_files
  for each row execute function app.tg_deal_files_receipt();

-- что это за файл (чек какой оплаты, договор, КП) — не меняется, как и сам файл (тот же текст, что у «КП»)
create or replace function app.tg_deal_files_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if app.is_merge() and app.only_moved(to_jsonb(new), to_jsonb(old)) then
    -- КП привязано к номеру сделки (напечатан в PDF): сделку с КП не объединить
    if old.kind = 'quote' and old.deleted_at is null then
      raise exception 'guard:merge_has_quote' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if new.deal_id <> old.deal_id or new.storage_path <> old.storage_path or new.mime <> old.mime
     or new.size_bytes <> old.size_bytes or new.uploaded_by <> old.uploaded_by or new.created_at <> old.created_at
     or new.filename is distinct from old.filename or new.kind <> old.kind or new.payment_id is distinct from old.payment_id then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  if old.deleted_at is not null then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  -- файл КП: подпись и удаление — только пока КП ещё не записано (откат неудачного составления). Вложенным условием:
  -- таблицы КП может ещё не быть, а запрос к ней разбирается, только когда до него доходит дело
  if old.kind = 'quote' and (new.note is distinct from old.note or new.deleted_at is not null) then
    if exists (select 1 from public.quotes q where q.file_id = old.id) then
      raise exception 'guard:quote_file' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;

drop policy deal_files_select on public.deal_files;
create policy deal_files_select on public.deal_files for select to authenticated
  using (
    deleted_at is null
    -- чек, договор и КП — с суммами: цеху не видны
    and (kind = 'upload' or (select app.sees_money()))
    and ((select app.sees_all_deals()) or exists (select 1 from public.deals d where d.id = deal_files.deal_id))
  );

-- ── Оплата ждёт чек ──
-- Таблица оплат только пополняется (правок нет), поэтому признак ставится при записи и дальше не меняется.
alter table public.deal_payments add column needs_receipt boolean not null default false;
comment on column public.deal_payments.needs_receipt is 'Оплата внесена менеджером после 18.11 — к ней нужен чек (deal_files.kind = receipt).';

create or replace function app.tg_deal_payments_receipt() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.needs_receipt := new.kind in ('prepayment', 'balance') and new.source = 'manual' and not app.is_import();
  return new;
end
$$;
create trigger deal_payments_needs_receipt before insert on public.deal_payments
  for each row execute function app.tg_deal_payments_receipt();

-- ── Доска: сколько оплат без чека — новая колонка в конец ──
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
  coalesce(t.open_tasks, 0) as open_tasks,
  (d.shared and d.status = 'open' and d.archived_at is null and (select app.shared_pool_open())) as shared,
  -- оплаты, к которым не прикреплён чек (сторнированные не считаются) — метка «Нет чека» на карточке
  (
    select count(*)::int from public.deal_payments p
    where p.deal_id = d.id and p.needs_receipt
      and not exists (select 1 from public.deal_payments r where r.reverses_payment_id = p.id)
      and not exists (select 1 from public.deal_files df where df.payment_id = p.id and df.deleted_at is null)
  ) as receipts_missing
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
