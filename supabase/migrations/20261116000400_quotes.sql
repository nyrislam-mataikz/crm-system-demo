-- Коммерческие предложения (КП) в один клик.
-- Прайс КП (quote_price_rules): цены DEMO по видам дверей и опциям — руководитель правит цены, коды строк неизменны.
-- КП (quotes): снимок позиций и сумм на момент составления + готовый PDF в файлах сделки. КП не редактируется:
-- новая цена — новое КП (новая версия). Отправки клиенту (quote_sends) — журнал, только добавление.

-- ── Прайс ──
create table public.quote_price_rules (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9_.]{3,60}$'),
  grp text not null check (grp in ('door', 'option', 'hardware', 'install', 'other')),
  label text not null check (char_length(btrim(label)) between 1 and 120),
  -- для дверей и опций: покрытие и число полотен; для дверей — верх ценового диапазона по высоте
  coating text check (coating is null or coating in ('eco', 'veneer', 'enamel', 'hidden_primer', 'hidden_enamel')),
  leaves smallint check (leaves is null or leaves in (1, 2, 4)),
  max_height_mm int check (max_height_mm is null or max_height_mm between 1000 and 5000),
  option_code text check (option_code is null or option_code in ('glass', 'casing_one_side', 'transom_two_sided', 'cnc', 'alu_box')),
  hinges smallint check (hinges is null or hinges in (2, 3, 4)),
  unit text not null default 'set' check (unit in ('set', 'pcs', 'm2', 'm', 'step')),
  price numeric(14, 2) not null check (price > -100000000 and price < 100000000),
  currency text not null default 'KZT' check (currency = 'KZT'),
  sort int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id),
  version int not null default 1,
  check (grp <> 'door' or (coating is not null and leaves is not null and max_height_mm is not null)),
  check (grp <> 'option' or (option_code is not null and coating is not null)),
  check (grp <> 'hardware' or hinges is not null),
  -- отрицательная цена — только у опции (скидка за упрощённую комплектацию)
  check (grp = 'option' or price >= 0)
);

-- код, группа и признаки строки неизменны: по ним считает цену программа; меняются цена, подпись и «в прайсе/убрано»
create or replace function app.tg_quote_price_rules_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.code <> old.code or new.grp <> old.grp or new.coating is distinct from old.coating or new.leaves is distinct from old.leaves
     or new.max_height_mm is distinct from old.max_height_mm or new.option_code is distinct from old.option_code
     or new.hinges is distinct from old.hinges or new.unit <> old.unit or new.created_at <> old.created_at then
    raise exception 'guard:immutable' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create trigger quote_price_rules_guard before update on public.quote_price_rules
  for each row execute function app.tg_quote_price_rules_guard();
create trigger quote_price_rules_touch before update on public.quote_price_rules
  for each row execute function app.tg_touch_updated_at();
create trigger quote_price_rules_version before update on public.quote_price_rules
  for each row execute function app.tg_bump_version();
create trigger quote_price_rules_no_delete before delete on public.quote_price_rules
  for each row execute function app.tg_no_delete();
create trigger quote_price_rules_audit after insert or update on public.quote_price_rules
  for each row execute function app.tg_audit();

-- ── Файл КП в файлах сделки: цех его не видит (цены), удалить или переподписать нельзя (на него ссылается КП) ──
-- Колонку kind, правила видимости и защиту файлов сделки задают миграции чеков (20261118000200) и бланка замера v3
-- (20261118000400): на сервере они выложены раньше «КП», на свежей базе идут после — итог одинаковый. Здесь — только
-- колонка «если ещё нет» и общий список видов файлов; доступ к файлу КП (kind = quote) — как к чеку: только тому, кто
-- видит деньги; файл КП не меняется и не удаляется, пока на него ссылается КП (проверка в app.tg_deal_files_guard).
alter table public.deal_files add column if not exists kind text not null default 'upload';
alter table public.deal_files drop constraint if exists deal_files_kind_check;
alter table public.deal_files add constraint deal_files_kind_check check (kind in ('upload', 'quote', 'receipt', 'contract', 'door'));

-- Видит ли сотрудник цены: руководитель с MFA и менеджер продаж (не цех) — как seesMoney() в коде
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


-- ── КП ──
create table public.quotes (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals (id) on delete restrict,
  -- порядковый номер КП внутри сделки: «КП № 1037-2»
  seq int not null check (seq between 1 and 999),
  -- позиции со всеми подписями и ценами на момент составления (снимок, см. lib/domain/quotes.ts)
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 60),
  discount_percent numeric(5, 2) not null default 0 check (discount_percent between 0 and 100),
  subtotal numeric(14, 2) not null check (subtotal >= 0),
  discount_amount numeric(14, 2) not null check (discount_amount >= 0),
  total numeric(14, 2) not null check (total >= 0),
  currency text not null default 'KZT' check (currency = 'KZT'),
  notes text check (notes is null or char_length(btrim(notes)) between 1 and 600),
  valid_until date,
  -- готовый PDF — файл сделки (виден в «Файлах», открывается по тем же правилам)
  file_id uuid not null unique references public.deal_files (id),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (deal_id, seq),
  check (discount_amount = round(subtotal * discount_percent / 100, 2)),
  check (total = subtotal - discount_amount)
);

create index quotes_deal_idx on public.quotes (deal_id, seq desc);

-- КП — снимок: ничего в нём не меняется (новая цена — новое КП)
create trigger quotes_immutable before update on public.quotes
  for each row execute function app.tg_no_delete();
create trigger quotes_no_delete before delete on public.quotes
  for each row execute function app.tg_no_delete();
create trigger quotes_audit after insert on public.quotes
  for each row execute function app.tg_audit();

-- Отправки клиенту: кто, когда, в какой чат (сообщение — в переписке)
create table public.quote_sends (
  id bigint generated always as identity primary key,
  quote_id uuid not null references public.quotes (id) on delete restrict,
  thread_id uuid not null references public.chat_threads (id) on delete restrict,
  -- одно сообщение — одна запись: повтор отправки (тот же clientMsgId) не раздваивает журнал
  message_id uuid unique references public.chat_messages (id) on delete restrict,
  sent_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);

create index quote_sends_quote_idx on public.quote_sends (quote_id, created_at desc);

create trigger quote_sends_immutable before update on public.quote_sends
  for each row execute function app.tg_no_delete();
create trigger quote_sends_no_delete before delete on public.quote_sends
  for each row execute function app.tg_no_delete();

-- Номер КП внутри сделки: программа считает его заранее (он напечатан в PDF) и подтверждает под замком сделки;
-- если за это время появилось другое КП — guard:quote_seq, и программа составит PDF заново со следующим номером
create or replace function public.svc_create_quote(
  p_actor uuid,
  p_deal_id uuid,
  p_seq int,
  p_lines jsonb,
  p_discount_percent numeric,
  p_subtotal numeric,
  p_notes text,
  p_valid_until date,
  p_file_id uuid
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_next int;
  v_id uuid;
  v_discount numeric(14, 2);
begin
  perform pg_advisory_xact_lock(hashtext('quote'), hashtext(p_deal_id::text));
  -- КП составляется по открытой сделке, к ней же привязан его PDF
  if not exists (select 1 from public.deals d where d.id = p_deal_id and d.status = 'open' and d.archived_at is null) then
    raise exception 'guard:deal_closed' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.deal_files f where f.id = p_file_id and f.deal_id = p_deal_id and f.kind = 'quote' and f.deleted_at is null) then
    raise exception 'guard:quote_file' using errcode = 'P0001';
  end if;
  -- сумма позиций считается и базой: цена × количество по каждой строке
  if p_subtotal <> coalesce((select sum(round((l ->> 'price')::numeric * (l ->> 'qty')::int, 2)) from jsonb_array_elements(p_lines) l), 0) then
    raise exception 'guard:quote_total' using errcode = 'P0001';
  end if;
  select coalesce(max(q.seq), 0) + 1 into v_next from public.quotes q where q.deal_id = p_deal_id;
  if p_seq <> v_next then
    raise exception 'guard:quote_seq' using errcode = 'P0001';
  end if;
  v_discount := round(p_subtotal * p_discount_percent / 100, 2);
  insert into public.quotes (deal_id, seq, lines, discount_percent, subtotal, discount_amount, total, notes, valid_until, file_id, created_by)
  values (p_deal_id, p_seq, p_lines, p_discount_percent, p_subtotal, v_discount, p_subtotal - v_discount, p_notes, p_valid_until, p_file_id, p_actor)
  returning id into v_id;
  return v_id;
end
$$;

revoke all on function public.svc_create_quote(uuid, uuid, int, jsonb, numeric, numeric, text, date, uuid) from public, anon, authenticated;
grant execute on function public.svc_create_quote(uuid, uuid, int, jsonb, numeric, numeric, text, date, uuid) to service_role;

-- ── Права ──
alter table public.quote_price_rules enable row level security;
alter table public.quotes enable row level security;
alter table public.quote_sends enable row level security;
revoke all on public.quote_price_rules, public.quotes, public.quote_sends from public, anon, authenticated, service_role;
grant select on public.quote_price_rules, public.quotes, public.quote_sends to authenticated;
grant select, insert, update on public.quote_price_rules to service_role;
grant select, insert on public.quotes, public.quote_sends to service_role;
grant usage on sequence public.quote_sends_id_seq to service_role;

-- Прайс видят руководитель и менеджеры продаж (цех цен не видит — как и суммы сделок)
create policy quote_price_rules_select on public.quote_price_rules for select to authenticated
  using ((select app.effective_role()) = 'admin'
         or ((select app.effective_role()) = 'manager'
             and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.team <> 'workshop')));
-- КП — по видимости сделки (менеджер — свои сделки), цеху не показываются
create policy quotes_select on public.quotes for select to authenticated
  using (((select app.effective_role()) = 'admin'
          or ((select app.effective_role()) = 'manager'
              and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.team <> 'workshop')))
         and exists (select 1 from public.deals d where d.id = quotes.deal_id));
create policy quote_sends_select on public.quote_sends for select to authenticated
  using (exists (select 1 from public.quotes q where q.id = quote_sends.quote_id));

-- ── Прайс DEMO (по коммерческим предложениям ноября 2026; цены — руководитель правит в «Прайс КП») ──
insert into public.quote_price_rules (code, grp, label, coating, leaves, max_height_mm, option_code, hinges, unit, price, sort) values
  -- одинарные двери: короб, доборка, наличник с двух сторон, фрамуга односторонняя
  ('door.1.eco.2100', 'door', 'Дверь экошпон, до 2100 мм', 'eco', 1, 2100, null, null, 'set', 203000, 100),
  ('door.1.eco.2300', 'door', 'Дверь экошпон, до 2300 мм', 'eco', 1, 2300, null, null, 'set', 212000, 101),
  ('door.1.eco.2500', 'door', 'Дверь экошпон, до 2500 мм', 'eco', 1, 2500, null, null, 'set', 230000, 102),
  ('door.1.eco.2700', 'door', 'Дверь экошпон, до 2700 мм', 'eco', 1, 2700, null, null, 'set', 248000, 103),
  ('door.1.eco.3000', 'door', 'Дверь экошпон, до 3000 мм', 'eco', 1, 3000, null, null, 'set', 270000, 104),
  ('door.1.veneer.2100', 'door', 'Дверь натуральный шпон, до 2100 мм', 'veneer', 1, 2100, null, null, 'set', 405000, 110),
  ('door.1.veneer.2300', 'door', 'Дверь натуральный шпон, до 2300 мм', 'veneer', 1, 2300, null, null, 'set', 423000, 111),
  ('door.1.veneer.2500', 'door', 'Дверь натуральный шпон, до 2500 мм', 'veneer', 1, 2500, null, null, 'set', 441000, 112),
  ('door.1.veneer.2700', 'door', 'Дверь натуральный шпон, до 2700 мм', 'veneer', 1, 2700, null, null, 'set', 468000, 113),
  ('door.1.veneer.3000', 'door', 'Дверь натуральный шпон, до 3000 мм', 'veneer', 1, 3000, null, null, 'set', 495000, 114),
  ('door.1.enamel.2100', 'door', 'Дверь итальянская эмаль, до 2100 мм', 'enamel', 1, 2100, null, null, 'set', 288000, 120),
  ('door.1.enamel.2300', 'door', 'Дверь итальянская эмаль, до 2300 мм', 'enamel', 1, 2300, null, null, 'set', 306000, 121),
  ('door.1.enamel.2500', 'door', 'Дверь итальянская эмаль, до 2500 мм', 'enamel', 1, 2500, null, null, 'set', 342000, 122),
  ('door.1.enamel.2700', 'door', 'Дверь итальянская эмаль, до 2700 мм', 'enamel', 1, 2700, null, null, 'set', 360000, 123),
  ('door.1.enamel.3000', 'door', 'Дверь итальянская эмаль, до 3000 мм', 'enamel', 1, 3000, null, null, 'set', 378000, 124),
  ('door.1.hidden_primer.2100', 'door', 'Скрытая дверь, грунт под покраску, до 2100 мм', 'hidden_primer', 1, 2100, null, null, 'set', 122000, 130),
  ('door.1.hidden_primer.2300', 'door', 'Скрытая дверь, грунт под покраску, до 2300 мм', 'hidden_primer', 1, 2300, null, null, 'set', 131000, 131),
  ('door.1.hidden_primer.2500', 'door', 'Скрытая дверь, грунт под покраску, до 2500 мм', 'hidden_primer', 1, 2500, null, null, 'set', 140000, 132),
  ('door.1.hidden_primer.2700', 'door', 'Скрытая дверь, грунт под покраску, до 2700 мм', 'hidden_primer', 1, 2700, null, null, 'set', 158000, 133),
  ('door.1.hidden_primer.3000', 'door', 'Скрытая дверь, грунт под покраску, до 3000 мм', 'hidden_primer', 1, 3000, null, null, 'set', 171000, 134),
  ('door.1.hidden_enamel.2500', 'door', 'Скрытая дверь, эмаль, до 2500 мм', 'hidden_enamel', 1, 2500, null, null, 'set', 243000, 140),
  ('door.1.hidden_enamel.3000', 'door', 'Скрытая дверь, эмаль, до 3000 мм', 'hidden_enamel', 1, 3000, null, null, 'set', 297000, 141),
  -- двустворчатые
  ('door.2.eco.2300', 'door', 'Двустворчатая дверь экошпон, до 2300 мм', 'eco', 2, 2300, null, null, 'set', 441000, 200),
  ('door.2.eco.2500', 'door', 'Двустворчатая дверь экошпон, до 2500 мм', 'eco', 2, 2500, null, null, 'set', 504000, 201),
  ('door.2.eco.3000', 'door', 'Двустворчатая дверь экошпон, до 3000 мм', 'eco', 2, 3000, null, null, 'set', 540000, 202),
  ('door.2.veneer.2300', 'door', 'Двустворчатая дверь натуральный шпон, до 2300 мм', 'veneer', 2, 2300, null, null, 'set', 855000, 210),
  ('door.2.veneer.2500', 'door', 'Двустворчатая дверь натуральный шпон, до 2500 мм', 'veneer', 2, 2500, null, null, 'set', 900000, 211),
  ('door.2.veneer.3000', 'door', 'Двустворчатая дверь натуральный шпон, до 3000 мм', 'veneer', 2, 3000, null, null, 'set', 990000, 212),
  ('door.2.enamel.2300', 'door', 'Двустворчатая дверь итальянская эмаль, до 2300 мм', 'enamel', 2, 2300, null, null, 'set', 648000, 220),
  ('door.2.enamel.2500', 'door', 'Двустворчатая дверь итальянская эмаль, до 2500 мм', 'enamel', 2, 2500, null, null, 'set', 720000, 221),
  ('door.2.enamel.3000', 'door', 'Двустворчатая дверь итальянская эмаль, до 3000 мм', 'enamel', 2, 3000, null, null, 'set', 765000, 222),
  -- четырёхстворчатые (ориентир: обычно цена уточняется под проект)
  ('door.4.eco.3000', 'door', 'Четырёхстворчатая дверь экошпон, до 3000 мм', 'eco', 4, 3000, null, null, 'set', 1080000, 300),
  ('door.4.veneer.3000', 'door', 'Четырёхстворчатая дверь натуральный шпон, до 3000 мм', 'veneer', 4, 3000, null, null, 'set', 1800000, 301),
  ('door.4.enamel.3000', 'door', 'Четырёхстворчатая дверь итальянская эмаль, до 3000 мм', 'enamel', 4, 3000, null, null, 'set', 1620000, 302),
  -- опции к двери (надбавка/скидка к цене полотна)
  ('opt.glass.1.eco', 'option', 'Стекло (одинарная, экошпон)', 'eco', 1, null, 'glass', null, 'set', 23000, 400),
  ('opt.glass.1.veneer', 'option', 'Стекло (одинарная, шпон)', 'veneer', 1, null, 'glass', null, 'set', 27000, 401),
  ('opt.glass.1.enamel', 'option', 'Стекло (одинарная, эмаль)', 'enamel', 1, null, 'glass', null, 'set', 27000, 402),
  ('opt.glass.2.eco', 'option', 'Стекло (двустворчатая, экошпон)', 'eco', 2, null, 'glass', null, 'set', 27000, 403),
  ('opt.glass.2.veneer', 'option', 'Стекло (двустворчатая, шпон)', 'veneer', 2, null, 'glass', null, 'set', 45000, 404),
  ('opt.glass.2.enamel', 'option', 'Стекло (двустворчатая, эмаль)', 'enamel', 2, null, 'glass', null, 'set', 45000, 405),
  ('opt.casing_one_side.1.eco', 'option', 'Наличник с одной стороны, без доборки (экошпон)', 'eco', 1, null, 'casing_one_side', null, 'set', -27000, 410),
  ('opt.casing_one_side.1.veneer', 'option', 'Наличник с одной стороны, без доборки (шпон)', 'veneer', 1, null, 'casing_one_side', null, 'set', -27000, 411),
  ('opt.transom_two_sided.1.eco', 'option', 'Фрамуга двусторонняя (экошпон)', 'eco', 1, null, 'transom_two_sided', null, 'set', 14000, 420),
  ('opt.transom_two_sided.1.veneer', 'option', 'Фрамуга двусторонняя (шпон)', 'veneer', 1, null, 'transom_two_sided', null, 'set', 18000, 421),
  ('opt.cnc.1.veneer', 'option', 'Фрезеровка ЧПУ (шпон)', 'veneer', 1, null, 'cnc', null, 'set', 36000, 430),
  ('opt.cnc.1.enamel', 'option', 'Фрезеровка ЧПУ (эмаль)', 'enamel', 1, null, 'cnc', null, 'set', 18000, 431),
  ('opt.alu_box.1.enamel', 'option', 'Алюминиевый короб (эмаль)', 'enamel', 1, null, 'alu_box', null, 'set', 36000, 440),
  -- фурнитура на дверь: петли, ручка, механизм
  ('hw.hinges.2', 'hardware', 'Фурнитура: 2 петли, ручка, механизм', null, null, null, null, 2, 'set', 32000, 500),
  ('hw.hinges.3', 'hardware', 'Фурнитура: 3 петли, ручка, механизм', null, null, null, null, 3, 'set', 40000, 501),
  ('hw.hinges.4', 'hardware', 'Фурнитура: 4 петли, ручка, механизм', null, null, null, null, 4, 'set', 47000, 502),
  -- установка
  ('install.door', 'install', 'Установка двери', null, null, null, null, null, 'set', 45000, 600),
  ('install.panel', 'install', 'Установка панелей', null, null, null, null, null, 'm2', 11000, 601),
  -- прочее: арки, перегородки, лестницы, панели (количество и размер вписывает менеджер)
  ('arch.eco.1300', 'other', 'Арка экошпон, ширина до 1300 мм', 'eco', null, null, null, null, 'set', 90000, 700),
  ('arch.eco.2000', 'other', 'Арка экошпон, ширина до 2000 мм', 'eco', null, null, null, null, 'set', 126000, 701),
  ('arch.eco.wide', 'other', 'Арка экошпон, ширина больше 2000 мм', 'eco', null, null, null, null, 'set', 144000, 702),
  ('arch.veneer.1300', 'other', 'Арка натуральный шпон, ширина до 1300 мм', 'veneer', null, null, null, null, 'set', 135000, 703),
  ('arch.veneer.2000', 'other', 'Арка натуральный шпон, ширина до 2000 мм', 'veneer', null, null, null, null, 'set', 270000, 704),
  ('arch.veneer.wide', 'other', 'Арка натуральный шпон, ширина больше 2000 мм', 'veneer', null, null, null, null, 'set', 360000, 705),
  ('arch.enamel.1300', 'other', 'Арка эмаль, ширина до 1300 мм', 'enamel', null, null, null, null, 'set', 144000, 706),
  ('arch.enamel.2000', 'other', 'Арка эмаль, ширина до 2000 мм', 'enamel', null, null, null, null, 'set', 225000, 707),
  ('partition.fixed', 'other', 'Стеклянная перегородка, стационарная', null, null, null, null, null, 'm2', 117000, 710),
  ('partition.sliding', 'other', 'Стеклянная перегородка, раздвижная', null, null, null, null, null, 'm2', 144000, 711),
  ('partition.door.2500', 'other', 'Стеклянная дверь распашная, до 2500 мм', null, null, null, null, null, 'set', 342000, 712),
  ('partition.door.3000', 'other', 'Стеклянная дверь распашная, до 3000 мм', null, null, null, null, null, 'set', 432000, 713),
  ('stairs.glass', 'other', 'Лестница, стеклянные перила', null, null, null, null, null, 'step', 117000, 720),
  ('stairs.pine', 'other', 'Лестница, сосна', null, null, null, null, null, 'step', 99000, 721),
  ('panel.veneer', 'other', 'Стеновые панели, натуральный шпон', 'veneer', null, null, null, null, 'm2', 72000, 730),
  ('panel.eco', 'other', 'Стеновые панели, экошпон', 'eco', null, null, null, null, 'm2', 32000, 731),
  ('plinth.veneer', 'other', 'Плинтус шпонированный', 'veneer', null, null, null, null, 'm', 9000, 740);
