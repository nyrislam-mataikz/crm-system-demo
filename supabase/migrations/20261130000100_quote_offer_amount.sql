-- 30.11: КП из генератора → сумма КП сделки.
-- Когда КП отправлено клиенту (запись в quote_sends), сумма этого КП становится суммой КП сделки (deals.offer_amount),
-- а сделка продаж переходит в «Коммерческое отправлено» — только вперёд (с «Новой заявки» и «Приняли в работу»),
-- дальше ушедшую сделку назад не двигаем. Закрытые и архивные сделки не трогаем.

create or replace function app.tg_quote_sends_offer() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_deal uuid;
  v_total numeric(14, 2);
begin
  select q.deal_id, q.total into v_deal, v_total from public.quotes q where q.id = new.quote_id;
  if v_deal is null or v_total is null or v_total <= 0 then
    return new;
  end if;
  update public.deals d set offer_amount = v_total
  where d.id = v_deal and d.status = 'open' and d.archived_at is null and d.offer_amount is distinct from v_total;
  if exists (select 1 from public.deals d where d.id = v_deal and d.status = 'open' and d.archived_at is null) then
    perform app.advance_deal_stage(v_deal, 'commercial');
  end if;
  return new;
end
$$;

revoke all on function app.tg_quote_sends_offer() from public;

drop trigger if exists quote_sends_offer on public.quote_sends;
create trigger quote_sends_offer after insert on public.quote_sends
  for each row execute function app.tg_quote_sends_offer();
