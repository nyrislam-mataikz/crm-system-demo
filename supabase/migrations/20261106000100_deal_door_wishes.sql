-- Пожелания клиента по дверям внутри сделки: менеджер записывает со слов клиента (по телефону, в переписке),
-- что тот хочет — помещение, сколько дверей, примерные размеры, покрытие, открывание, фурнитуру. Это не замер:
-- все поля необязательные, точные размеры потом снимает замерщик по своему бланку.
-- Одна строка — группа одинаковых дверей («Спальни, 3 шт, 800×2100, шпон»). Описание двери (spec) — того же вида,
-- что дверь в бланке замера (app.valid_measurement_doors), чтобы его можно было потом перенести в бланк.
-- Удаление — мягкое (видно в журнале, кто и когда убрал), запись — только сервером после проверки прав.

create table public.deal_door_wishes (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals (id) on delete restrict,
  qty smallint not null default 1 check (qty between 1 and 99),
  spec jsonb not null check (jsonb_typeof(spec) = 'object' and app.valid_measurement_doors(jsonb_build_array(spec)) and pg_column_size(spec) < 8192),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id),
  check ((deleted_at is null) = (deleted_by is null))
);

create index deal_door_wishes_deal_idx on public.deal_door_wishes (deal_id, created_at) where deleted_at is null;

-- к какой сделке и кем создано — не меняется; удалённое пожелание не возвращается и не правится
create or replace function app.tg_deal_door_wishes_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.deal_id <> old.deal_id or new.created_by <> old.created_by or new.created_at <> old.created_at then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  if old.deleted_at is not null then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create trigger deal_door_wishes_guard before update on public.deal_door_wishes
  for each row execute function app.tg_deal_door_wishes_guard();
create trigger deal_door_wishes_touch before update on public.deal_door_wishes
  for each row execute function app.tg_touch_updated_at();
create trigger deal_door_wishes_version before update on public.deal_door_wishes
  for each row execute function app.tg_bump_version();
create trigger deal_door_wishes_no_delete before delete on public.deal_door_wishes
  for each row execute function app.tg_no_delete();
create trigger deal_door_wishes_audit after insert or update on public.deal_door_wishes
  for each row execute function app.tg_audit();

alter table public.deal_door_wishes enable row level security;
revoke all on public.deal_door_wishes from public, anon, authenticated, service_role;
grant select on public.deal_door_wishes to authenticated;
grant select, insert, update on public.deal_door_wishes to service_role;

-- видит тот, кто видит саму сделку (RLS сделок), и только неудалённые
create policy deal_door_wishes_select on public.deal_door_wishes for select to authenticated
  using (
    (select app.effective_role()) in ('admin', 'manager')
    and deleted_at is null
    and exists (select 1 from public.deals d where d.id = deal_id)
  );
