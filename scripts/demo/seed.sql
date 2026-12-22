-- DEMO CRM — тестовые данные. Все люди, телефоны, адреса, переписка и суммы вымышлены.
-- Запуск: npm run demo-seed (scripts/demo-seed.ts создаёт сотрудников и вызывает этот файл).
-- Период: последние ~4 месяца по сегодня (даты сдвигает scripts/demo-seed.ts). Заливается только в пустую базу.
\set ON_ERROR_STOP on
begin;
-- режим переноса истории: даты задаём сами, без уведомлений и построчного журнала на каждую строку
set local app.import_mode = 'on';
set local timezone = 'Asia/Almaty';
select setseed(0.2026);

do $$ begin
  if exists (select 1 from public.deals) then
    raise exception 'В базе уже есть сделки. Демо-данные заливаются в пустую базу: npx supabase db reset, затем npm run demo-seed';
  end if;
  if (select count(*) from public.profiles where email like '%@demo.local') < 10 then
    raise exception 'Нет демо-сотрудников: запускайте через npm run demo-seed';
  end if;
end $$;

-- ── вспомогательные функции (живут до конца сеанса) ──
create function pg_temp.ri(a int, b int) returns int language sql volatile as $f$ select a + floor(random() * (b - a + 1))::int $f$;
create function pg_temp.pick(arr text[]) returns text language sql volatile as $f$ select arr[1 + floor(random() * cardinality(arr))::int] $f$;
create function pg_temp.wpick(arr text[], w int[]) returns text language plpgsql volatile as $f$
declare total int := 0; acc int := 0; r float8; i int;
begin
  for i in 1..cardinality(w) loop total := total + w[i]; end loop;
  r := random() * total;
  for i in 1..cardinality(w) loop acc := acc + w[i]; if r < acc then return arr[i]; end if; end loop;
  return arr[cardinality(arr)];
end $f$;
create function pg_temp.at(d date, h int, m int) returns timestamptz language sql stable as $f$
  select (d + make_time(h, m, 0)) at time zone 'Asia/Almaty' $f$;
-- рабочее время: вечер и ночь — на утро, воскресенье — на понедельник
create function pg_temp.biz(t timestamptz) returns timestamptz language plpgsql volatile as $f$
declare l timestamp := t at time zone 'Asia/Almaty'; d date := l::date; h numeric;
begin
  h := extract(hour from l) + extract(minute from l) / 60.0;
  if h >= 19.5 then d := d + 1; l := d + make_time(9 + floor(random() * 2)::int, floor(random() * 60)::int, 0);
  elsif h < 9 then l := d + make_time(9 + floor(random() * 2)::int, floor(random() * 60)::int, 0);
  end if;
  if extract(isodow from l) = 7 then l := (l::date + 1) + make_time(10, floor(random() * 50)::int, 0); end if;
  return l at time zone 'Asia/Almaty';
end $f$;
create function pg_temp.phone() returns text language plpgsql volatile as $f$
declare p text;
begin
  loop
    -- явно вымышленный ряд +7 700 000 XX XX: случайный «настоящий» номер мог бы принадлежать реальному человеку
    p := '+7700000' || pg_temp.ri(1000, 9999)::text;
    exit when not exists (select 1 from public.contacts where phone_e164 = p) and not exists (select 1 from public.profiles where phone_e164 = p);
  end loop;
  return p;
end $f$;
-- {полное имя, имя}
create function pg_temp.person() returns text[] language plpgsql volatile as $f$
declare fem boolean := random() < 0.55; f text; s text;
begin
  if fem then
    f := pg_temp.pick(array['Айгерим','Динара','Асель','Гульнара','Жанар','Мадина','Сауле','Камила','Анна','Елена','Ольга','Наталья',
      'Ирина','Татьяна','Светлана','Аружан','Дана','Зарина','Лаура','Карина','Юлия','Марина','Виктория','Айжан','Гаухар','Меруерт']);
  else
    f := pg_temp.pick(array['Ерлан','Данияр','Нурлан','Бауыржан','Руслан','Асхат','Ержан','Айдос','Марат','Арман','Серик','Канат',
      'Алексей','Андрей','Максим','Игорь','Евгений','Павел','Артём','Олжас','Санжар','Азамат','Ринат','Виталий','Бекзат','Нурсултан']);
  end if;
  s := pg_temp.pick(array['Ахметов','Касымов','Нурланов','Сериков','Жумабаев','Оспанов','Искаков','Тулегенов','Бекмуханов','Абдрахманов',
    'Кенжебаев','Мусин','Иванов','Петров','Ким','Цой','Пак','Смирнов','Кузнецов','Попов','Волков','Морозов','Лебедев','Новиков',
    'Сапаров','Есимов','Байжанов','Ермеков','Омаров','Рахимов','Сулейменов','Утепов']);
  if fem and s not in ('Ким','Цой','Пак') then s := s || 'а'; end if;
  return array[f || ' ' || s, f];
end $f$;
create function pg_temp.address() returns text language sql volatile as $f$
  select pg_temp.pick(array['ул. Абая','пр. Достык','ул. Сатпаева','ул. Розыбакиева','ул. Жандосова','пр. Аль-Фараби','ул. Тимирязева',
    'ул. Гагарина','ул. Толе би','ул. Байзакова','ул. Шевченко','ул. Кабанбай батыра','ул. Навои','ул. Торайгырова','ул. Ауэзова',
    'ул. Манаса','ул. Жарокова','ул. Байтурсынова','мкр. Самал-2','мкр. Орбита-1','мкр. Коктем-2','мкр. Мамыр-4','мкр. Аксай-3',
    'мкр. Жетысу-2','ул. Брусиловского','ул. Утепова','пр. Райымбека','ул. Тлендиева'])
    || ', ' || pg_temp.ri(1, 240) || case when random() < 0.65 then ', кв. ' || pg_temp.ri(1, 320) else '' end
$f$;
create function pg_temp.coat_title(c text) returns text language sql immutable as $f$
  select case c when 'hidden_primer' then 'Скрытые двери под покраску' when 'hidden_enamel' then 'Скрытые двери в эмали'
    when 'eco' then 'Двери экошпон' when 'veneer' then 'Двери натуральный шпон' when 'enamel' then 'Двери итальянская эмаль' end $f$;
create function pg_temp.coat_short(c text) returns text language sql immutable as $f$
  select case c when 'hidden_primer' then 'скрытые под покраску' when 'hidden_enamel' then 'скрытые в эмали'
    when 'eco' then 'экошпон' when 'veneer' then 'натуральный шпон' when 'enamel' then 'эмаль' end $f$;
create function pg_temp.unit_price(c text, h int) returns numeric language sql stable as $f$
  select coalesce((select price from public.quote_price_rules where code like 'door.1.' || c || '.%' and max_height_mm >= h
                   order by max_height_mm limit 1),
                  (select max(price) from public.quote_price_rules where code like 'door.1.' || c || '.%')) $f$;
create function pg_temp.step_hours(c text) returns numeric language sql volatile as $f$
  select (case c
    when 'consult' then 0.1 + random() * 5
    when 'commercial' then 2 + random() * 70
    when 'showroom_invite' then 20 + random() * 70
    when 'showroom_visited' then 24 + random() * 120
    when 'awaiting_prepayment' then 24 + random() * 150
    when 'prepaid' then 2 + random() * 120
    when 'measurement_scheduled' then 0.5 + random() * 30
    when 'measured' then 20 + random() * 80
    when 'production' then 20 + random() * 100
    else 24 + random() * 72 end)::numeric $f$;
-- двери в бланке замера (формат проверяет база: app.valid_measurement_doors)
create function pg_temp.doors_json(n int, c text, h int) returns jsonb language plpgsql volatile as $f$
declare out jsonb := '[]'::jsonb; room text; hidden boolean := c like 'hidden%'; d jsonb; i int; hh int;
begin
  for i in 1..n loop
    room := pg_temp.pick(array['Спальня','Детская','Гостиная','Кухня','Санузел','Ванная','Кабинет','Гардеробная','Прихожая','Кладовая']);
    hh := h - pg_temp.ri(0, 2) * 50;
    d := jsonb_build_object('room', room, 'width_mm', pg_temp.pick(array['700','800','800','900'])::int, 'height_mm', hh,
      'ceiling_mm', hh + pg_temp.ri(250, 600), 'leaves', 1,
      'opening', pg_temp.pick(array['left_in','right_in','left_out','right_out']),
      'wall_width_mm', pg_temp.pick(array['100','120','150','200'])::int, 'hinges', case when hh > 2400 then 4 else 3 end,
      'handle', true, 'mechanism', true, 'thumbturn', room in ('Санузел','Ванная'), 'cylinder', false,
      'coatings', case c when 'hidden_primer' then '["primer"]'::jsonb when 'hidden_enamel' then '["paint"]'::jsonb
                         when 'eco' then '["pvc"]'::jsonb when 'veneer' then '["veneer"]'::jsonb else '["paint"]'::jsonb end);
    if hidden then
      d := d || jsonb_build_object('edge', 'aluminum', 'edge_color', pg_temp.pick(array['black','champagne','gray']), 'casing', 'none');
    else
      d := d || jsonb_build_object('edge', case c when 'veneer' then 'veneer' when 'enamel' then 'enamel' else 'aluminum' end,
                                   'casing', 'both_sides', 'casing_width_mm', 70);
    end if;
    if random() < 0.25 then d := d || jsonb_build_object('notes', pg_temp.pick(array['Проём неровный, нужен добор',
      'Пол ещё не залит, высоту уточнить', 'Открывание в сторону окна', 'Розетка рядом с проёмом'])); end if;
    out := out || jsonb_build_array(d);
  end loop;
  return out;
end $f$;

-- сотрудники и справочники
create temp table st on commit drop as select split_part(email, '@', 1) as k, id, full_name, sipuni_ext as ext from public.profiles where email like '%@demo.local';
create function pg_temp.sid(k text) returns uuid language sql stable as $f$ select id from st where st.k = $1 $f$;
create function pg_temp.sname(u uuid) returns text language sql stable as $f$ select full_name from st where id = u $f$;
create function pg_temp.sext(u uuid) returns text language sql stable as $f$ select ext from st where id = u $f$;
create temp table stg on commit drop as
  select p.code as p, s.code, s.id, s.name from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where s.archived_at is null;
create function pg_temp.stage(p text, c text) returns uuid language sql stable as $f$ select id from stg where stg.p = $1 and stg.code = $2 $f$;

update public.lost_reasons set archived_at = now() where name like '%amoCRM%' and archived_at is null;

-- канал WhatsApp (демо-номер, мост в демо не подключён)
insert into public.chat_channels (provider, external_id, transport, plain_id, label, state, enabled, is_default_outbound, created_at)
values ('baileys', gen_random_uuid(), 'whatsapp', '77000000001', 'WhatsApp DEMO', 'active', true, true, timestamptz '2026-09-01 09:00+05');

-- ── сообщения, звонки, задачи ──
create function pg_temp.msg(p_thread uuid, p_deal uuid, p_contact uuid, p_dir text, p_body text, p_at timestamptz, p_sender uuid) returns void
language plpgsql as $f$
declare v_ch uuid := (select id from public.chat_channels limit 1);
begin
  if p_dir = 'in' then
    insert into public.chat_messages (thread_id, channel_id, contact_id, deal_id, direction, origin, external_id, type, body, msg_timestamp, created_at)
    values (p_thread, v_ch, p_contact, p_deal, 'in', 'customer', gen_random_uuid(), 'text', p_body, p_at, p_at);
  else
    insert into public.chat_messages (thread_id, channel_id, contact_id, deal_id, direction, origin, external_id, client_msg_id, sender_id,
      author_name, type, body, status, status_at, sent_at, delivered_at, read_at, msg_timestamp, created_at)
    values (p_thread, v_ch, p_contact, p_deal, 'out', 'crm', gen_random_uuid(), gen_random_uuid(), p_sender, pg_temp.sname(p_sender),
      'text', p_body, case when p_at > now() - interval '3 hours' then 'delivered' else 'read' end, p_at + interval '1 minute',
      p_at, p_at + interval '5 seconds', case when p_at > now() - interval '3 hours' then null else p_at + interval '7 minutes' end, p_at, p_at);
  end if;
end $f$;

create sequence pg_temp.call_seq start 1001;
create function pg_temp.call(p_dir text, p_phone text, p_emp uuid, p_contact uuid, p_deal uuid, p_at timestamptz, p_result text, p_talk int, p_created boolean)
returns void language plpgsql as $f$
begin
  insert into public.calls (provider, external_id, direction, client_phone, client_number_raw, line_number, scheme_name, employee_id, employee_ext,
    ringing_exts, contact_id, deal_id, deal_created, origin, status, result, hangup_status, started_at, answered_at, ended_at, talk_seconds,
    recording_status, created_at)
  values ('sipuni', 'demo-' || nextval('pg_temp.call_seq'), p_dir, p_phone, p_phone, '+77000000001',
    case when p_dir = 'in' then 'Входящие DEMO' else null end,
    case when p_result = 'missed' then null else p_emp end,
    case when p_result = 'missed' then null else pg_temp.sext(p_emp) end,
    case when p_dir = 'in' then (select array_agg(ext order by ext) from st where ext is not null) else '{}' end,
    p_contact, p_deal, p_created, case when p_dir = 'out' and random() < 0.6 then 'crm' else 'phone' end, 'ended', p_result,
    case p_result when 'answered' then 'NORMAL_CLEARING' when 'busy' then 'USER_BUSY' else 'NO_ANSWER' end,
    p_at, case when p_result = 'answered' then p_at + interval '9 seconds' end,
    p_at + make_interval(secs => p_talk + 12), p_talk, 'none', p_at);
end $f$;

create function pg_temp.task(p_deal uuid, p_contact uuid, p_assignee uuid, p_kind text, p_title text, p_due timestamptz, p_done timestamptz,
  p_result text, p_created timestamptz, p_by uuid) returns void language plpgsql as $f$
begin
  insert into public.tasks (deal_id, contact_id, assignee_id, kind, title, due_at, status, result, completed_at, completed_by, created_by, created_at, updated_at)
  values (p_deal, p_contact, p_assignee, p_kind::public.task_kind, p_title, p_due,
    case when p_done is null then 'open' else 'done' end::public.task_status,
    p_result, p_done, case when p_done is not null then p_assignee end, p_by, p_created, coalesce(p_done, p_created));
end $f$;

create temp table wsq (sales_deal uuid, sales_number bigint, contact uuid, title text, amount numeric, doors int, term int, address text,
  city text, codes text[], times timestamptz[], created_by uuid) on commit drop;

-- ── сделки продаж: клиент, путь по воронке, оплаты, замер, звонки, переписка, задачи ──
create temp table seeds on commit drop as
select g as i,
       pg_temp.at(date '2026-09-01' + floor((current_date - date '2026-09-01') * sqrt(random()))::int,
                  pg_temp.wpick(array['8','9','10','11','12','13','14','15','16','17','18','19','20','21','22','23'],
                                array[2,6,9,10,9,8,8,9,9,8,7,6,5,4,3,2])::int,
                  pg_temp.ri(0, 59)) as created_at
from generate_series(1, 300) g;
delete from seeds where created_at > now() - interval '25 minutes';

do $seed$
declare
  v_now timestamptz := now();
  v_transfer timestamptz := timestamptz '2026-11-14 18:00:00+05';
  v_admin uuid := pg_temp.sid('admin'); v_alia uuid := pg_temp.sid('alia'); v_dmitry uuid := pg_temp.sid('dmitry');
  v_zhanna uuid := pg_temp.sid('zhanna'); v_timur uuid := pg_temp.sid('timur'); v_maria uuid := pg_temp.sid('maria');
  v_nurzhan uuid := pg_temp.sid('nurzhan'); v_oleg uuid := pg_temp.sid('oleg');
  v_channel uuid := (select id from public.chat_channels limit 1);
  v_reasons uuid[] := (select array_agg(id order by sort) from public.lost_reasons where archived_at is null);
  v_nocontact uuid := (select id from public.lost_reasons where name = 'Не выходит на связь');
  v_hw numeric := (select price from public.quote_price_rules where code = 'hw.hinges.3');
  v_inst numeric := (select price from public.quote_price_rules where code = 'install.door');
  v_rot int := 0;
  r record;
  v_mgrs uuid[]; v_owner uuid; v_owner2 uuid; v_src text; v_via text; v_assigned timestamptz; v_creator uuid;
  v_contact uuid; v_person text[]; v_first text; v_phone text; v_city text; v_addr text; v_repeat uuid;
  v_coating text; v_height int; v_doors int; v_amount numeric; v_title text;
  v_path text[]; v_aim text; v_lost_at int; v_stop int; v_special text;
  v_codes text[]; v_times timestamptz[]; v_cur int; v_t timestamptz; v_t2 timestamptz; v_next text;
  v_closed timestamptz; v_final text; v_lost_reason uuid; v_lost_comment text;
  v_deal uuid; v_number bigint; v_term int; v_won timestamptz; v_balance_t timestamptz;
  v_prepay uuid; v_prepay_amt numeric; v_pct int;
  v_meas_t timestamptz; v_measurer uuid; v_mstatus text; v_doors_json jsonb; v_mdue date; v_mlate boolean;
  v_wcodes text[]; v_wtimes timestamptz[]; v_wt timestamptz; v_k int; v_idx int;
  v_thread uuid; v_last timestamptz; v_lastdir text; v_lastbody text; v_await timestamptz; v_unread boolean;
  v_body text; v_by uuid; v_due timestamptz; v_x numeric;
  v_ws_stages text[] := array['w_new','w_materials','w_cutting','w_assembly','w_prep_paint','w_painting','w_painted','w_hardware',
                              'w_quality','w_packed','w_delivery','w_install','w_paid','won'];
begin
  for r in select * from seeds order by created_at loop
    -- кто на линии в этот день
    v_mgrs := array[v_alia, v_dmitry, v_zhanna];
    if r.created_at >= timestamptz '2026-10-01 00:00+05' then v_mgrs := v_mgrs || v_timur; end if;
    if r.created_at < v_transfer then v_mgrs := v_mgrs || v_maria; end if;

    v_src := pg_temp.wpick(array['whatsapp','whatsapp_ad','instagram','phone','website','referral','walk_in'], array[34,16,14,15,11,6,4]);
    -- повторный клиент: 5 % заявок от тех, кто уже покупал или отказывался
    v_repeat := null; v_contact := null;
    if random() < 0.05 then
      select d.id, d.contact_id, d.owner_id into v_repeat, v_contact, v_owner
      from public.deals d join public.pipelines p on p.id = d.pipeline_id and p.code = 'sales'
      where d.status <> 'open' and d.closed_at < r.created_at and d.owner_id = any (v_mgrs)
      order by random() limit 1;
    end if;
    if v_contact is null then
      v_repeat := null;
      v_owner := v_mgrs[1 + (v_rot % cardinality(v_mgrs))]; v_rot := v_rot + 1;
      v_person := pg_temp.person(); v_first := v_person[2]; v_phone := pg_temp.phone();
      v_city := pg_temp.wpick(array['Алматы','Конаев','Талгар','Каскелен'], array[86,5,5,4]);
      v_addr := pg_temp.address();
      insert into public.contacts (full_name, phone_e164, messenger_name, city, address, source_channel, created_by, created_at, updated_at)
      values (case when random() < 0.12 then v_first else v_person[1] end, v_phone,
              case when v_src like 'whatsapp%' then v_first end, v_city, v_addr, v_src::public.source_channel,
              case when v_src in ('referral','walk_in') then v_owner end, r.created_at, r.created_at)
      returning id into v_contact;
    else
      select full_name, split_part(full_name, ' ', 1), phone_e164, coalesce(city, 'Алматы'), coalesce(address, pg_temp.address())
        into v_body, v_first, v_phone, v_city, v_addr from public.contacts where id = v_contact;
      v_person := array[v_body, v_first];
      v_src := 'whatsapp';
    end if;

    v_via := case when v_repeat is not null then 'returning'
                  when v_src = 'phone' then 'call'
                  when v_src in ('referral','walk_in') then 'manual'
                  when extract(hour from r.created_at) >= 20 or extract(hour from r.created_at) < 9 then 'queue'
                  else 'rotation' end;
    v_assigned := case when v_via = 'queue' then pg_temp.biz(r.created_at + interval '30 minutes') else r.created_at + make_interval(mins => pg_temp.ri(0, 3)) end;
    if v_assigned > v_now then v_assigned := v_now - interval '1 minute'; end if;

    -- что и сколько
    v_coating := pg_temp.wpick(array['hidden_primer','eco','enamel','veneer','hidden_enamel'], array[36,25,19,14,6]);
    v_height := pg_temp.wpick(array['2100','2300','2500','2700'], array[45,30,15,10])::int;
    v_doors := case when random() < 0.06 then pg_temp.ri(10, 18) else pg_temp.ri(2, 8) end;
    v_amount := round(v_doors * (pg_temp.unit_price(v_coating, v_height) + v_hw + v_inst) * (case when random() < 0.3 then 0.95 else 1 end) / 1000) * 1000;

    -- путь по воронке
    v_path := array['new','consult','commercial'];
    if random() < 0.35 then v_path := v_path || array['showroom_invite','showroom_visited']; end if;
    v_path := v_path || array['awaiting_prepayment','prepaid','measurement_scheduled','measured','production'];
    v_x := random();
    v_aim := case when v_x < 0.34 then 'won' when v_x < 0.76 then 'lost' else 'open' end;
    v_lost_at := least(pg_temp.wpick(array['1','2','3','4','5','6'], array[22,26,26,10,9,7])::int, array_position(v_path, 'awaiting_prepayment'));
    v_stop := pg_temp.ri(1, cardinality(v_path));
    v_special := case when random() < 0.05 then pg_temp.pick(array['stairs','designer']) end;

    v_codes := array['new']; v_times := array[r.created_at]; v_cur := 1; v_t := r.created_at;
    loop
      exit when v_aim = 'open' and v_cur >= v_stop;
      exit when v_aim = 'lost' and v_cur >= v_lost_at;
      exit when v_cur >= cardinality(v_path);
      v_next := v_path[v_cur + 1];
      v_t2 := pg_temp.biz(greatest(v_t, v_assigned) + make_interval(secs => (pg_temp.step_hours(v_next) * 3600)::int));
      exit when v_t2 > v_now;
      v_cur := v_cur + 1; v_t := v_t2;
      v_codes := v_codes || v_next; v_times := v_times || v_t;
    end loop;
    if v_special is not null and v_cur between 2 and 3 then
      v_t2 := pg_temp.biz(v_t + make_interval(hours => pg_temp.ri(20, 70)));
      if v_t2 <= v_now then v_codes := v_codes || v_special; v_times := v_times || v_t2; v_t := v_t2; end if;
    end if;

    -- итог: цех → успешно, отказ, или в работе
    v_final := v_codes[cardinality(v_codes)]; v_closed := null; v_lost_reason := null; v_lost_comment := null;
    v_won := null; v_wcodes := null; v_wtimes := null; v_term := null; v_balance_t := null;
    if v_final = 'production' then
      v_term := pg_temp.ri(18, 34);
      v_wcodes := array['w_new']; v_wtimes := array[v_t + interval '40 minutes']; v_wt := v_t + interval '40 minutes';
      for v_k in 2..cardinality(v_ws_stages) loop
        v_wt := pg_temp.biz(v_wt + make_interval(secs => ((v_term * 24.0 / 12) * (0.6 + random() * 0.8) * 3600)::int));
        exit when v_wt > v_now;
        v_wcodes := v_wcodes || v_ws_stages[v_k]; v_wtimes := v_wtimes || v_wt;
      end loop;
      if v_wcodes[cardinality(v_wcodes)] = 'won' then
        v_won := v_wtimes[cardinality(v_wtimes)];
        v_balance_t := v_wtimes[array_position(v_wcodes, 'w_paid')];
        v_codes := v_codes || 'won'::text; v_times := v_times || v_won; v_final := 'won'; v_closed := v_won;
      end if;
    elsif v_aim = 'lost' and v_cur >= v_lost_at then
      v_t2 := pg_temp.biz(v_t + make_interval(hours => pg_temp.ri(24, 280)));
      if v_t2 <= v_now then
        v_codes := v_codes || 'lost'::text; v_times := v_times || v_t2; v_final := 'lost'; v_closed := v_t2;
        v_lost_reason := v_reasons[1 + floor(random() * cardinality(v_reasons))::int];
        v_lost_comment := case when random() < 0.45 then pg_temp.pick(array['Купили у конкурентов дешевле', 'Решили отложить ремонт до весны',
          'Не устроил срок изготовления', 'Выбрали готовые двери в магазине', 'Перестали отвечать после КП', 'Бюджет меньше в два раза']) end;
      end if;
    end if;
    -- давно зависшие ранние заявки менеджеры закрывают
    if v_final not in ('won','lost') and v_t < v_now - interval '40 days'
       and coalesce(array_position(v_path, v_final), 1) < array_position(v_path, 'prepaid') then
      v_t2 := pg_temp.biz(v_t + make_interval(days => pg_temp.ri(10, 30)));
      if v_t2 <= v_now then
        v_codes := v_codes || 'lost'::text; v_times := v_times || v_t2; v_final := 'lost'; v_closed := v_t2;
        v_lost_reason := coalesce(v_nocontact, v_reasons[1]); v_lost_comment := null;
      end if;
    end if;

    -- ответственный: открытые сделки ушедшей сотрудницы переданы 14.11
    v_owner2 := v_owner;
    if v_owner = v_maria and (v_closed is null or v_closed > v_transfer) then v_owner2 := v_zhanna; end if;

    v_title := case when array_position(v_codes, 'commercial') is null and v_final <> 'won'
                    then pg_temp.pick(array['Заявка: ', 'Консультация: ', '']) || lower(pg_temp.coat_title(v_coating))
                         || case when random() < 0.5 then ', уточнить количество' else '' end
                    else pg_temp.coat_title(v_coating) || ', ' || v_doors || ' шт' end;
    v_creator := case when v_src in ('referral','walk_in') then v_owner end;

    insert into public.deals (title, contact_id, owner_id, pipeline_id, stage_id, amount, city, address, doors_count, source_channel, channel_id,
      first_touch_at, lost_reason_id, lost_comment, closed_at, stage_changed_at, created_by, created_at, updated_at, offer_amount, order_summary,
      production_term_days, production_started_on, production_due_on, installation_required, contract_number, repeat_of)
    values (left(v_title, 160), v_contact, v_owner2, (select id from public.pipelines where code = 'sales'), pg_temp.stage('sales', v_final),
      case when array_position(v_codes, 'commercial') is not null then v_amount end, v_city, v_addr,
      case when array_position(v_codes, 'commercial') is not null then v_doors end,
      v_src::public.source_channel, case when v_src like 'whatsapp%' then v_channel end, r.created_at,
      v_lost_reason, v_lost_comment, v_closed, v_times[cardinality(v_times)], v_creator, r.created_at, v_times[cardinality(v_times)],
      case when array_position(v_codes, 'commercial') is not null then v_amount end,
      case when array_position(v_codes, 'production') is not null then left(v_doors || ' дв. ' || pg_temp.coat_short(v_coating) || ', фурнитура, установка', 160) end,
      v_term, case when v_term is not null then (v_times[array_position(v_codes, 'production')] at time zone 'Asia/Almaty')::date end,
      case when v_term is not null then (v_times[array_position(v_codes, 'production')] at time zone 'Asia/Almaty')::date + v_term end,
      case when array_position(v_codes, 'measured') is not null then random() < 0.85 end,
      null, v_repeat)
    returning id, number into v_deal, v_number;
    if v_term is not null then update public.deals set contract_number = 'Д-2026/' || v_number where id = v_deal; end if;

    -- история: создание, назначение, этапы
    insert into public.deal_events (deal_id, actor_id, actor_kind, kind, payload, occurred_at)
    values (v_deal, v_creator, case when v_creator is null then 'webhook' else 'user' end::public.actor_kind, 'created',
            jsonb_build_object('source', v_src), r.created_at);
    if v_creator is null then
      insert into public.deal_events (deal_id, actor_id, actor_kind, kind, payload, occurred_at)
      values (v_deal, null, 'system', 'owner_changed', jsonb_build_object('from', null, 'to', v_owner), v_assigned);
    end if;
    if v_owner2 <> v_owner then
      insert into public.deal_events (deal_id, actor_id, actor_kind, kind, payload, occurred_at)
      values (v_deal, v_admin, 'user', 'owner_changed', jsonb_build_object('from', v_owner, 'to', v_owner2), v_transfer);
    end if;
    insert into public.lead_assignments (deal_id, profile_id, via, assigned_at) values (v_deal, v_owner, v_via, v_assigned);
    for v_k in 1..cardinality(v_codes) loop
      v_by := case when v_times[v_k] > v_transfer and v_owner = v_maria then v_owner2 else v_owner end;
      insert into public.deal_stage_history (deal_id, from_stage_id, to_stage_id, changed_by, actor_kind, source, changed_at)
      values (v_deal, case when v_k > 1 then pg_temp.stage('sales', v_codes[v_k - 1]) end, pg_temp.stage('sales', v_codes[v_k]),
              case when v_k = 1 then v_creator else v_by end,
              case when v_k = 1 then (case when v_creator is null then 'webhook' else 'user' end) else 'user' end::public.actor_kind,
              case when v_k = 1 and v_creator is null then 'system' else 'user' end, v_times[v_k]);
    end loop;

    -- оплаты: предоплата при «Предоплата получена», остаток — когда цех закрыл «100% оплачено»
    v_prepay := null;
    v_idx := array_position(v_codes, 'prepaid');
    if v_idx is not null then
      v_pct := pg_temp.wpick(array['70','50','100','60'], array[66,20,7,7])::int;
      v_prepay_amt := round(v_amount * v_pct / 100.0 / 1000) * 1000;
      insert into public.deal_payments (deal_id, kind, amount, method, paid_on, comment, idempotency_key, source, created_by, created_at)
      values (v_deal, 'prepayment', v_prepay_amt, pg_temp.wpick(array['kaspi','bank_transfer','cash','card'], array[46,26,18,10])::public.payment_method,
              (v_times[v_idx] at time zone 'Asia/Almaty')::date, 'Предоплата ' || v_pct || '%', gen_random_uuid(), 'manual',
              case when v_times[v_idx] > v_transfer and v_owner = v_maria then v_owner2 else v_owner end, v_times[v_idx])
      returning id into v_prepay;
      update public.deals set prepayment_percent = v_pct where id = v_deal;
      if v_balance_t is not null and v_amount - v_prepay_amt > 0 then
        insert into public.deal_payments (deal_id, kind, amount, method, paid_on, comment, idempotency_key, source, created_by, created_at)
        values (v_deal, 'balance', v_amount - v_prepay_amt, pg_temp.wpick(array['kaspi','bank_transfer','cash'], array[50,30,20])::public.payment_method,
                (v_balance_t at time zone 'Asia/Almaty')::date, 'Остаток при доставке', gen_random_uuid(), 'manual', v_owner2, v_balance_t);
      end if;
    end if;

    -- замер
    v_idx := array_position(v_codes, 'measurement_scheduled');
    if v_idx is not null or v_final = 'prepaid' then
      v_measurer := case when v_number % 3 = 0 then v_oleg else v_nurzhan end;
      if array_position(v_codes, 'measured') is not null then
        v_mstatus := 'done'; v_meas_t := v_times[array_position(v_codes, 'measured')] - make_interval(hours => pg_temp.ri(1, 4));
      elsif v_idx is not null then
        v_mstatus := 'scheduled';
        v_meas_t := pg_temp.at(((greatest(v_times[v_idx], v_now - interval '1 day') + make_interval(days => pg_temp.ri(0, 5))) at time zone 'Asia/Almaty')::date,
                               pg_temp.ri(10, 17), pg_temp.pick(array['0','30'])::int);
        if extract(isodow from v_meas_t) = 7 then v_meas_t := v_meas_t + interval '1 day'; end if;
      else
        v_mstatus := 'pending'; v_meas_t := null;
      end if;
      v_doors_json := pg_temp.doors_json(v_doors, v_coating, v_height);
      -- срок замера — 3 дня после предоплаты; обычно укладываются (срок по договорённости с клиентом), иногда позже — с причиной
      v_mdue := case when v_prepay is not null then (v_times[array_position(v_codes, 'prepaid')] at time zone 'Asia/Almaty')::date + 3 end;
      v_mlate := false;
      if v_mstatus <> 'pending' and v_mdue is not null and (v_meas_t at time zone 'Asia/Almaty')::date > v_mdue then
        if random() < 0.82 then v_mdue := (v_meas_t at time zone 'Asia/Almaty')::date + pg_temp.ri(0, 1); else v_mlate := true; end if;
      end if;
      insert into public.measurements (deal_id, status, due_on, trigger_payment_id, measurer_id, scheduled_start, duration_min, scheduled_by, instructions,
        lat, lng, deal_number, customer_name, customer_phone, city, address, form_date, doors_count, production_term_days, installation_required,
        measurer_notes, done_at, done_by, created_by, created_at, updated_at, doors, is_late_scheduled, late_reason, completed_late)
      values (v_deal, v_mstatus::public.measurement_status,
        v_mdue,
        v_prepay, case when v_mstatus <> 'pending' then v_measurer end, case when v_mstatus <> 'pending' then v_meas_t end, 60,
        case when v_mstatus <> 'pending' then v_owner2 end,
        case when v_mstatus <> 'pending' and random() < 0.4 then pg_temp.pick(array['Позвонить за час до приезда', 'Домофон не работает, звонить на телефон',
          'Клиент хочет обсудить цвет кромки', 'Парковка во дворе, въезд с ул. Сатпаева']) end,
        43.2 + (random() - 0.5) * 0.12, 76.9 + (random() - 0.5) * 0.2,
        case when v_mstatus <> 'pending' then v_number end, case when v_mstatus <> 'pending' then v_person[1] end,
        case when v_mstatus <> 'pending' then v_phone end, v_city, case when v_mstatus <> 'pending' then v_addr end,
        case when v_mstatus = 'done' then (v_meas_t at time zone 'Asia/Almaty')::date end,
        case when v_mstatus = 'done' then v_doors end,
        case when v_mstatus = 'done' then coalesce(v_term, pg_temp.ri(18, 34)) end,
        case when v_mstatus = 'done' then random() < 0.85 end,
        case when v_mstatus = 'done' and random() < 0.35 then pg_temp.pick(array['Стены под покраску готовы, проёмы ровные',
          'Нужна фрамуга над входной дверью в зал', 'Клиент просит кромку цвета шампань', 'Высота потолков разная в комнатах']) end,
        case when v_mstatus = 'done' then v_meas_t + interval '1 hour' end, case when v_mstatus = 'done' then v_measurer end,
        v_owner2, coalesce(v_times[array_position(v_codes, 'prepaid')], v_times[1]),
        coalesce(v_meas_t + interval '1 hour', v_times[cardinality(v_times)]),
        case when v_mstatus = 'done' then v_doors_json else '[]'::jsonb end,
        v_mlate, case when v_mlate then pg_temp.pick(array['Клиент в отъезде до конца недели', 'Ремонт ещё не закончен, стены не готовы',
          'Клиент попросил перенести на удобный день', 'У замерщиков нет свободного окна раньше']) end,
        case when v_mstatus = 'done' then v_mdue is not null and (v_meas_t at time zone 'Asia/Almaty')::date > v_mdue end);
    end if;

    -- в цех: отдельная сделка воронки «Цех» (создаётся ниже, по порядку дат)
    if v_wcodes is not null then
      insert into wsq values (v_deal, v_number, v_contact, pg_temp.coat_title(v_coating) || ', ' || v_doors || ' шт', v_amount, v_doors, v_term,
                              v_addr, v_city, v_wcodes, v_wtimes, v_owner2);
    end if;

    -- задачи: выполненные по пути и одна открытая у сделки в работе
    for v_k in 2..cardinality(v_codes) loop
      continue when v_codes[v_k] in ('lost','won') or random() < 0.45;
      v_by := case when v_times[v_k] > v_transfer and v_owner = v_maria then v_owner2 else v_owner end;
      perform pg_temp.task(v_deal, null, v_by,
        case v_codes[v_k] when 'consult' then 'call' when 'awaiting_prepayment' then 'call' when 'showroom_visited' then 'meeting' else 'follow_up' end,
        case v_codes[v_k] when 'consult' then 'Связаться с клиентом' when 'commercial' then 'Подготовить и отправить КП'
          when 'showroom_invite' then 'Пригласить в шоурум' when 'showroom_visited' then 'Встреча в шоуруме'
          when 'awaiting_prepayment' then 'Обсудить условия и предоплату' when 'prepaid' then 'Напомнить о предоплате'
          when 'measurement_scheduled' then 'Согласовать дату замера' when 'measured' then 'Проверить бланк замера'
          when 'production' then 'Передать заказ в цех' else 'Уточнить детали' end,
        v_times[v_k] - interval '30 minutes', v_times[v_k] - interval '5 minutes',
        pg_temp.pick(array['Дозвонился, всё согласовали', 'Клиент подтвердил', 'Отправил в WhatsApp', 'Договорились', 'Сделано', null]),
        v_times[v_k - 1], v_by);
    end loop;
    if v_final not in ('won','lost') then
      v_x := random();
      v_due := case when v_x < 0.15 then pg_temp.biz(v_now - make_interval(days => pg_temp.ri(1, 5)))
                    when v_x < 0.55 and localtime < time '17:30' then greatest(pg_temp.at(current_date, pg_temp.ri(10, 18), pg_temp.pick(array['0','15','30','45'])::int),
                                                                             date_trunc('hour', v_now) + make_interval(hours => pg_temp.ri(1, 2)))
                    when v_x < 0.55 then pg_temp.biz(pg_temp.at(current_date + 1, pg_temp.ri(10, 18), pg_temp.pick(array['0','15','30','45'])::int))
                    else pg_temp.biz(pg_temp.at(current_date + pg_temp.ri(1, 7), pg_temp.ri(10, 18), pg_temp.pick(array['0','30'])::int)) end;
      perform pg_temp.task(v_deal, null, v_owner2,
        case when v_final in ('new','consult','awaiting_prepayment') then 'call' when v_final = 'showroom_invite' then 'meeting' else 'follow_up' end,
        case v_final when 'new' then 'Перезвонить и уточнить запрос' when 'consult' then 'Уточнить размеры и количество дверей'
          when 'commercial' then 'Узнать решение по КП' when 'showroom_invite' then 'Подтвердить визит в шоурум'
          when 'showroom_visited' then 'Отправить расчёт после шоурума' when 'stairs' then 'Передать запрос на лестницу'
          when 'designer' then 'Отправить дизайнеру каталог покрытий' when 'awaiting_prepayment' then 'Напомнить о предоплате'
          when 'prepaid' then 'Назначить замер' when 'measurement_scheduled' then 'Проверить, что замерщик подтвердил время'
          when 'measured' then 'Согласовать смету по замеру' when 'production' then 'Уточнить у цеха срок готовности' else 'Связаться с клиентом' end,
        v_due, null, null, least(v_times[cardinality(v_times)], v_due - interval '1 hour'), v_owner2);
    end if;

    -- примечания
    if random() < 0.32 then
      insert into public.notes (deal_id, kind, body, author_id, created_at)
      values (v_deal, 'note', pg_temp.pick(array['Клиент просит перезвонить после 18:00', 'Хотят двери в цвет стен, стены светло-серые',
        'Ремонт закончат через месяц, замер можно планировать', 'Интересуются рассрочкой Kaspi', 'Сравнивают с двумя другими фабриками',
        'Важно: маленький ребёнок, нужен доводчик', 'Дизайнер клиента пришлёт план квартиры', 'Попросили скидку за объём',
        'Квартира в новостройке, черновая отделка', 'Нужна установка до Нового года']),
        case when v_times[cardinality(v_times)] > v_transfer and v_owner = v_maria then v_owner2 else v_owner end,
        v_times[1] + (v_times[cardinality(v_times)] - v_times[1]) * random());
    end if;

    -- звонки
    if v_src = 'phone' then
      perform pg_temp.call('in', v_phone, v_owner, v_contact, v_deal, r.created_at - interval '1 minute', 'answered', pg_temp.ri(60, 420), true);
    end if;
    for v_k in 2..cardinality(v_codes) loop
      continue when v_codes[v_k] not in ('consult','awaiting_prepayment','measurement_scheduled','commercial') or random() < 0.35;
      v_x := random();
      perform pg_temp.call('out', v_phone, case when v_times[v_k] > v_transfer and v_owner = v_maria then v_owner2 else v_owner end,
        v_contact, v_deal, v_times[v_k] - make_interval(mins => pg_temp.ri(5, 50)),
        case when v_x < 0.7 then 'answered' when v_x < 0.92 then 'no_answer' else 'busy' end,
        case when v_x < 0.7 then pg_temp.ri(35, 540) else 0 end, false);
    end loop;

    -- переписка WhatsApp
    if v_src like 'whatsapp%' or (v_src = 'instagram' and random() < 0.4) then
      -- повторный клиент пишет в тот же чат: переписка продолжается, чат привязан к новой сделке
      select id into v_thread from public.chat_threads where channel_id = v_channel and chat_type = 'whatsapp' and chat_id = substr(v_phone, 2);
      if v_thread is null then
        insert into public.chat_threads (channel_id, contact_id, chat_type, chat_id, deal_id, last_message_at, created_at)
        values (v_channel, v_contact, 'whatsapp', substr(v_phone, 2), v_deal, r.created_at, r.created_at) returning id into v_thread;
      else
        update public.chat_threads set deal_id = v_deal where id = v_thread;
      end if;
      insert into public.contact_handles (contact_id, chat_type, chat_id, created_at) values (v_contact, 'whatsapp', substr(v_phone, 2), r.created_at)
      on conflict do nothing;
      v_last := r.created_at;
      perform pg_temp.msg(v_thread, v_deal, v_contact, 'in', case when v_src = 'whatsapp_ad' then 'Здравствуйте! Увидел(а) рекламу. ' else 'Здравствуйте! ' end
        || pg_temp.pick(array['Сколько стоят ' || lower(pg_temp.coat_title(v_coating)) || '?', 'Интересуют ' || lower(pg_temp.coat_title(v_coating)) || ', можно цены?',
           'Нужны межкомнатные двери в новую квартиру, подскажите по ценам', 'Делаете скрытые двери под покраску? Какие сроки?']), v_last, null);
      v_t := pg_temp.biz(v_last + make_interval(mins => pg_temp.ri(3, 35)));
      if v_t <= v_now then
        perform pg_temp.msg(v_thread, v_deal, v_contact, 'out', 'Здравствуйте, ' || v_first || '! Спасибо за обращение. '
          || pg_temp.coat_title(v_coating) || ' — от ' || to_char(pg_temp.unit_price(v_coating, 2100), 'FM999 999') || ' ₸ за комплект с коробом. '
          || 'Сколько дверей вам нужно и какая высота потолков?', v_t, v_owner); v_last := v_t;
        v_t := v_last + make_interval(mins => pg_temp.ri(4, 180));
        if v_t <= v_now then
          perform pg_temp.msg(v_thread, v_deal, v_contact, 'in', pg_temp.pick(array[v_doors || ' двери, потолки ' || round(v_height / 1000.0 + 0.3, 1) || ' м',
            'Нужно ' || v_doors || ' шт, высота примерно ' || v_height || ' мм', 'Дверей ' || v_doors || ', в санузел нужна с защёлкой']), v_t, null); v_last := v_t;
        end if;
      end if;
      for v_k in 2..cardinality(v_codes) loop
        v_t := greatest(v_last + interval '2 minutes', v_times[v_k] - make_interval(mins => pg_temp.ri(2, 20)));
        exit when v_t > v_now;
        v_by := case when v_times[v_k] > v_transfer and v_owner = v_maria then v_owner2 else v_owner end;
        if v_codes[v_k] = 'commercial' then
          perform pg_temp.msg(v_thread, v_deal, v_contact, 'out', 'Отправляю коммерческое предложение: ' || v_doors || ' шт, итого '
            || to_char(v_amount, 'FM999 999 999') || ' ₸ с фурнитурой и установкой. Посмотрите, пожалуйста 🙏', v_t, v_by); v_last := v_t;
          v_t := v_last + make_interval(mins => pg_temp.ri(20, 600));
          if v_t <= v_now then perform pg_temp.msg(v_thread, v_deal, v_contact, 'in', pg_temp.pick(array['Спасибо, посмотрим и вернёмся',
            'Получили, обсудим с мужем', 'Спасибо! А можно скидку, если закажем сразу всё?']), v_t, null); v_last := v_t; end if;
        elsif v_codes[v_k] = 'showroom_invite' then
          perform pg_temp.msg(v_thread, v_deal, v_contact, 'out', 'Приглашаем в шоурум — посмотрите покрытия вживую. Работаем пн–сб с 10:00 до 19:00. Когда вам удобно?', v_t, v_by); v_last := v_t;
          v_t := v_last + make_interval(mins => pg_temp.ri(10, 300));
          if v_t <= v_now then perform pg_temp.msg(v_thread, v_deal, v_contact, 'in', pg_temp.pick(array['Давайте в субботу в 12:00', 'Завтра после обеда сможем', 'Хорошо, подъедем в четверг']), v_t, null); v_last := v_t; end if;
        elsif v_codes[v_k] = 'prepaid' then
          perform pg_temp.msg(v_thread, v_deal, v_contact, 'in', pg_temp.pick(array['Перевела предоплату на Kaspi', 'Оплатили предоплату, проверьте пожалуйста', 'Отправил предоплату переводом']), v_t, null); v_last := v_t;
          v_t := pg_temp.biz(v_last + make_interval(mins => pg_temp.ri(3, 40)));
          if v_t <= v_now then perform pg_temp.msg(v_thread, v_deal, v_contact, 'out', 'Получили, спасибо! Замерщик свяжется с вами, чтобы согласовать время.', v_t, v_by); v_last := v_t; end if;
        elsif v_codes[v_k] = 'measurement_scheduled' then
          perform pg_temp.msg(v_thread, v_deal, v_contact, 'out', 'Замер назначен. Замерщик позвонит за час до приезда.', v_t, v_by); v_last := v_t;
          v_t := v_last + make_interval(mins => pg_temp.ri(5, 120));
          if v_t <= v_now then perform pg_temp.msg(v_thread, v_deal, v_contact, 'in', pg_temp.pick(array['Хорошо, ждём', 'Отлично, спасибо!', 'Ок 👍']), v_t, null); v_last := v_t; end if;
        elsif v_codes[v_k] = 'production' then
          perform pg_temp.msg(v_thread, v_deal, v_contact, 'out', 'Заказ передан в цех. Срок изготовления — ' || coalesce(v_term, 25) || ' дней, будем держать вас в курсе.', v_t, v_by); v_last := v_t;
        elsif v_codes[v_k] = 'won' then
          perform pg_temp.msg(v_thread, v_deal, v_contact, 'out', 'Двери установлены! Спасибо, что выбрали нас 🙏 Будем рады вашему отзыву.', v_t, v_by); v_last := v_t;
          v_t := v_last + make_interval(mins => pg_temp.ri(30, 600));
          if v_t <= v_now then perform pg_temp.msg(v_thread, v_deal, v_contact, 'in', pg_temp.pick(array['Спасибо, всё отлично!', 'Очень довольны, спасибо команде!', 'Спасибо, красиво получилось']), v_t, null); v_last := v_t; end if;
        elsif v_codes[v_k] = 'lost' then
          perform pg_temp.msg(v_thread, v_deal, v_contact, 'in', pg_temp.pick(array['Спасибо, пока не актуально', 'Мы уже заказали в другом месте', 'Решили отложить, напишем позже']), v_t, null); v_last := v_t;
          v_t := pg_temp.biz(v_last + make_interval(mins => pg_temp.ri(5, 90)));
          if v_t <= v_now then perform pg_temp.msg(v_thread, v_deal, v_contact, 'out', 'Поняли вас. Если появятся вопросы — пишите, будем рады помочь.', v_t, v_by); v_last := v_t; end if;
        end if;
      end loop;
      -- свежий вопрос клиента без ответа
      v_await := null;
      if v_final not in ('won','lost') and random() < 0.45 then
        v_t := greatest(v_last + interval '5 minutes', v_now - make_interval(mins => pg_temp.ri(10, 2000)));
        if v_t <= v_now then
          perform pg_temp.msg(v_thread, v_deal, v_contact, 'in', pg_temp.pick(array['Добрый день, есть новости?', 'А можно сделать дверь шире, 900 мм?',
            'Подскажите, сколько по времени изготовление?', 'Можно приехать в шоурум в воскресенье?', 'Скиньте, пожалуйста, фото готовых работ',
            'А рассрочка есть?', 'Здравствуйте, когда сможете сделать замер?']), v_t, null);
          v_last := v_t; v_await := v_t;
        end if;
      end if;
      update public.chat_threads t set
        last_message_at = m.last_at, last_message_preview = left(m.last_body, 200), last_message_direction = m.last_dir,
        last_inbound_at = m.last_in, last_inbound_received_at = m.last_in, last_outbound_at = m.last_out,
        awaiting_reply_since = v_await, updated_at = m.last_at
      from (select max(msg_timestamp) as last_at, max(msg_timestamp) filter (where direction = 'in') as last_in,
                   max(msg_timestamp) filter (where direction = 'out') as last_out,
                   (array_agg(body order by msg_timestamp desc))[1] as last_body, (array_agg(direction order by msg_timestamp desc))[1] as last_dir
            from public.chat_messages where thread_id = v_thread) m
      where t.id = v_thread;
      insert into public.chat_thread_reads (thread_id, user_id, last_read_at)
      values (v_thread, v_owner2, case when v_await is not null then v_await - interval '1 minute' else v_last end),
             (v_thread, v_admin, case when v_await is not null or random() < 0.1 then v_last - interval '1 hour' else v_last end)
      on conflict (user_id, thread_id) do update set last_read_at = excluded.last_read_at;
    end if;
  end loop;
end
$seed$;

-- ── сделки цеха (по порядку передачи в цех) ──
do $ws$
declare
  r record; v_deal uuid; v_number bigint; v_owner uuid; v_k int;
begin
  for r in select * from wsq order by times[1] loop
    v_owner := case when r.sales_number % 4 = 0 then pg_temp.sid('erbolat') else pg_temp.sid('sergey') end;
    insert into public.deals (title, contact_id, owner_id, pipeline_id, stage_id, amount, city, address, doors_count, source_channel, closed_at,
      stage_changed_at, created_by, created_at, updated_at, order_summary, production_term_days, production_started_on, production_due_on,
      installation_required, contract_number, comment)
    values (left(r.title, 160), r.contact, v_owner, (select id from public.pipelines where code = 'workshop'),
      pg_temp.stage('workshop', r.codes[cardinality(r.codes)]), null, r.city, r.address, r.doors, 'manual',
      case when r.codes[cardinality(r.codes)] = 'won' then r.times[cardinality(r.times)] end,
      r.times[cardinality(r.times)], r.created_by, r.times[1], r.times[cardinality(r.times)],
      left(r.doors || ' дв., фурнитура, установка', 160), r.term, (r.times[1] at time zone 'Asia/Almaty')::date,
      (r.times[1] at time zone 'Asia/Almaty')::date + r.term, true, 'Д-2026/' || r.sales_number,
      'Заказ из сделки продаж №' || r.sales_number)
    returning id, number into v_deal, v_number;
    insert into public.deal_events (deal_id, actor_id, actor_kind, kind, payload, occurred_at)
    values (v_deal, r.created_by, 'user', 'created', jsonb_build_object('source', 'manual'), r.times[1]);
    for v_k in 1..cardinality(r.codes) loop
      insert into public.deal_stage_history (deal_id, from_stage_id, to_stage_id, changed_by, actor_kind, source, changed_at)
      values (v_deal, case when v_k > 1 then pg_temp.stage('workshop', r.codes[v_k - 1]) end, pg_temp.stage('workshop', r.codes[v_k]),
              case when v_k = 1 then r.created_by else v_owner end, 'user', 'user', r.times[v_k]);
    end loop;
    if r.codes[cardinality(r.codes)] <> 'won' then
      perform pg_temp.task(v_deal, null, v_owner, 'follow_up',
        case r.codes[cardinality(r.codes)] when 'w_new' then 'Заказать материалы' when 'w_painting' then 'Проверить покраску'
          when 'w_packed' then 'Согласовать доставку с клиентом' when 'w_delivery' then 'Доставка и разгрузка' when 'w_install' then 'Установка у клиента'
          else 'Обновить этап заказа' end,
        pg_temp.biz(pg_temp.at(current_date + pg_temp.ri(0, 3), pg_temp.ri(10, 17), 0)), null, null, r.times[cardinality(r.times)], v_owner);
    end if;
  end loop;
end
$ws$;

-- две ошибочные предоплаты исправлены сторно (видно в «Расшифровке» ERP)
do $rev$
declare r record;
begin
  for r in select p.* from public.deal_payments p join public.deals d on d.id = p.deal_id
           where p.kind = 'prepayment' and d.status = 'won' order by p.paid_on limit 2 offset 5 loop
    insert into public.deal_payments (deal_id, kind, amount, method, paid_on, comment, reverses_payment_id, idempotency_key, source, created_by, created_at)
    values (r.deal_id, 'reversal', -r.amount, r.method, r.paid_on, 'Ошибочно внесено дважды — сторно', r.id, gen_random_uuid(), 'manual', r.created_by, r.created_at + interval '20 minutes');
    insert into public.deal_payments (deal_id, kind, amount, method, paid_on, comment, idempotency_key, source, created_by, created_at)
    values (r.deal_id, 'prepayment', r.amount, r.method, r.paid_on, 'Предоплата (внесено заново)', gen_random_uuid(), 'manual', r.created_by, r.created_at + interval '25 minutes');
  end loop;
end
$rev$;

-- пропущенные звонки с незнакомых номеров
do $calls$
declare v_i int; v_t timestamptz;
begin
  for v_i in 1..55 loop
    v_t := pg_temp.at(date '2026-09-01' + floor((current_date - date '2026-09-01') * sqrt(random()))::int, pg_temp.ri(8, 21), pg_temp.ri(0, 59));
    continue when v_t > now();
    perform pg_temp.call('in', pg_temp.phone(), null, null, null, v_t, 'missed', 0, false);
  end loop;
end
$calls$;

-- пожелания по дверям и доп. заказы
insert into public.deal_door_wishes (deal_id, qty, spec, created_by, created_at)
select d.id, pg_temp.ri(1, 4), jsonb_build_object('room', pg_temp.pick(array['Спальня','Детская','Гостиная','Санузел','Кабинет']),
  'width_mm', 800, 'height_mm', pg_temp.pick(array['2100','2300','2500'])::int, 'coatings', jsonb_build_array(pg_temp.pick(array['primer','veneer','pvc','paint']))),
  d.owner_id, d.created_at + interval '2 hours'
from public.deals d join public.pipeline_stages s on s.id = d.stage_id
where d.status = 'open' and s.code in ('consult','commercial','showroom_invite','showroom_visited','awaiting_prepayment') and random() < 0.4;

insert into public.deal_extra_orders (deal_id, kind, description, amount, created_by, created_at)
select d.id, x.kind, x.descr, x.amount, d.owner_id, d.closed_at - interval '20 days'
from (select id, owner_id, closed_at, row_number() over (order by closed_at) rn from public.deals
      where status = 'won' and pipeline_id = (select id from public.pipelines where code = 'sales')) d
join (values (3, 'stairs', 'Лестница на второй этаж, ступени из ясеня', 1450000), (7, 'partition', 'Стеклянная перегородка в кабинет', 620000),
             (11, 'furniture', 'Шкаф-купе в прихожую в цвет дверей', 480000), (15, 'other', 'Стеновые панели в гостиной, 12 м²', 390000),
             (19, 'partition', 'Раздвижная перегородка на кухню', 540000), (23, 'stairs', 'Ограждение лестницы, стекло', 870000)) x(n, kind, descr, amount)
  on x.n = d.rn;

-- заявки с сайта (форма расчёта)
insert into public.site_leads (dedupe_key, received_at, payload, contact_id, deal_id, deal_created)
select encode(sha256(convert_to('demo-site:' || d.id, 'UTF8')), 'hex'), d.created_at,
       jsonb_build_object('Name', split_part(c.full_name, ' ', 1), 'Phone', c.phone_e164, 'formname', 'Расчёт стоимости',
                          'Двери', coalesce(d.doors_count, pg_temp.ri(2, 6)), 'page', 'https://demo-crm.example/calc'),
       c.id, d.id, true
from public.deals d join public.contacts c on c.id = d.contact_id where d.source_channel = 'website';

-- ── смены менеджеров (пн–сб) ──
insert into public.shift_days (profile_id, day, started_at, late, ended_at, updated_at)
select s.id, g.day, x.started, x.started > pg_temp.at(g.day, 9, 30), case when g.day < current_date then x.ended end, coalesce(x.ended, x.started)
from st s
cross join lateral (select d::date as day from generate_series(date '2026-09-01', current_date, interval '1 day') d) g
cross join lateral (select pg_temp.at(g.day, 8, 50) + make_interval(mins => (case when random() < 0.12 then pg_temp.ri(41, 95) else pg_temp.ri(0, 35) end)) as started,
                           pg_temp.at(g.day, 18, 0) + make_interval(mins => pg_temp.ri(0, 80)) as ended) x
where s.k in ('alia','dmitry','zhanna','timur','maria') and extract(isodow from g.day) < 7 and random() > 0.05
  and (s.k <> 'timur' or g.day >= date '2026-10-01') and (s.k <> 'maria' or g.day <= date '2026-11-14')
  and x.started < now();

-- ── уведомления ──
insert into public.notifications (user_id, kind, deal_id, task_id, title, body, link, dedupe_key, created_at, read_at)
select t.assignee_id, case when t.due_at <= now() then 'task_overdue' else 'task_soon' end, t.deal_id, t.id,
       case when t.due_at <= now() then 'Просрочена задача: ' || left(t.title, 150) else 'Через 15 минут: ' || left(t.title, 150) end,
       'Сделка №' || d.number, '/deals/' || d.number, 'demo-t:' || t.id,
       least(now(), greatest(t.due_at - interval '15 minutes', now() - interval '3 days')),
       case when t.due_at < now() - interval '1 day' then t.due_at + interval '2 hours' end
from public.tasks t join public.deals d on d.id = t.deal_id
where t.status = 'open' and t.due_at < now() + interval '20 minutes';

insert into public.notifications (user_id, kind, deal_id, measurement_id, title, body, link, dedupe_key, created_at, read_at)
select m.measurer_id, 'measurement_assign', m.deal_id, m.id, 'Новый замер: сделка №' || m.deal_number,
       to_char(m.scheduled_start, 'DD.MM HH24:MI') || ' · ' || m.address, '/m/' || m.id, 'demo-ma:' || m.id,
       m.created_at, case when m.scheduled_start < now() then m.scheduled_start end
from public.measurements m where m.status = 'scheduled';

insert into public.notifications (user_id, kind, deal_id, measurement_id, title, body, link, dedupe_key, created_at, read_at)
select d.owner_id, 'measurement_done', d.id, m.id, 'Сделка №' || d.number || ': замер выполнен', m.doors_count || ' дв. в бланке.',
       '/measurements/' || m.id, 'demo-md:' || m.id, m.done_at, case when m.done_at < now() - interval '2 days' then m.done_at + interval '1 hour' end
from public.measurements m join public.deals d on d.id = m.deal_id where m.status = 'done' and m.done_at > now() - interval '12 days';

insert into public.notifications (user_id, kind, deal_id, title, link, dedupe_key, created_at, read_at)
select d.owner_id, 'workshop_new', d.id, 'Новый заказ в цех: сделка №' || d.number, '/deals/' || d.number, 'demo-wn:' || d.id, d.created_at,
       case when d.created_at < now() - interval '2 days' then d.created_at + interval '3 hours' end
from public.deals d where d.pipeline_id = (select id from public.pipelines where code = 'workshop') and d.created_at > now() - interval '14 days';

-- ── справочники для менеджеров ──
insert into public.chat_templates (title, body, created_by, created_at) values
  ('Приветствие', 'Здравствуйте, {имя}! Спасибо за обращение в DEMO CRM. Подскажите, сколько дверей вам нужно и какая высота потолков?', pg_temp.sid('admin'), timestamptz '2026-09-01 10:00+05'),
  ('Адрес шоурума', 'Наш шоурум: г. Алматы, ул. Примерная, 1. Работаем пн–сб с 10:00 до 19:00. Ждём вас!', pg_temp.sid('admin'), timestamptz '2026-09-01 10:05+05'),
  ('Предоплата', '{имя}, для запуска заказа нужна предоплата 70%. Оплатить можно Kaspi, картой или переводом на счёт.', pg_temp.sid('admin'), timestamptz '2026-09-01 10:10+05'),
  ('Замер', 'Замер бесплатный при заказе. Замерщик приедет в удобное время и сделает все расчёты на месте.', pg_temp.sid('admin'), timestamptz '2026-09-01 10:15+05'),
  ('Сроки', 'Срок изготовления — от 18 до 35 рабочих дней в зависимости от покрытия.', pg_temp.sid('admin'), timestamptz '2026-09-02 11:00+05'),
  ('Отзыв', 'Спасибо, что выбрали нас! Будем благодарны за отзыв — это очень помогает нам расти 🙏', pg_temp.sid('admin'), timestamptz '2026-09-05 12:00+05');

insert into public.ai_knowledge (title, content, created_by, created_at) values
  ('Сроки изготовления', 'Скрытые двери под покраску — 18–25 рабочих дней, экошпон — 20–28, шпон и эмаль — 25–35. Срок считается с замера.', pg_temp.sid('admin'), timestamptz '2026-09-03 10:00+05'),
  ('Оплата', 'Предоплата 70%, остаток при доставке. Принимаем Kaspi, карты, наличные и перевод на счёт.', pg_temp.sid('admin'), timestamptz '2026-09-03 10:05+05'),
  ('Гарантия', 'Гарантия на двери — 36 месяцев, на фурнитуру — 12 месяцев.', pg_temp.sid('admin'), timestamptz '2026-09-03 10:10+05'),
  ('Замер', 'Замер бесплатный по Алматы. За городом — по договорённости. Замерщик приезжает со образцами покрытий.', pg_temp.sid('admin'), timestamptz '2026-09-03 10:15+05'),
  ('Шоурум', 'Шоурум: г. Алматы, ул. Примерная, 1. Пн–сб 10:00–19:00, воскресенье — выходной.', pg_temp.sid('admin'), timestamptz '2026-09-03 10:20+05');

insert into public.ignored_phones (phone_e164, label, created_by, created_at) values
  ('+77000000077', 'Поставщик фурнитуры', pg_temp.sid('admin'), timestamptz '2026-09-10 10:00+05'),
  ('+77000000078', 'Курьерская служба', pg_temp.sid('admin'), timestamptz '2026-10-02 10:00+05');

-- ── чат команды ──
create temp table team_msgs (chat uuid, author uuid, kind text, body text, task uuid, at timestamptz) on commit drop;
do $team$
declare
  v_admin uuid := pg_temp.sid('admin'); v_alia uuid := pg_temp.sid('alia'); v_dmitry uuid := pg_temp.sid('dmitry');
  v_zhanna uuid := pg_temp.sid('zhanna'); v_timur uuid := pg_temp.sid('timur'); v_sergey uuid := pg_temp.sid('sergey');
  v_erbolat uuid := pg_temp.sid('erbolat'); v_nurzhan uuid := pg_temp.sid('nurzhan'); v_oleg uuid := pg_temp.sid('oleg');
  v_sales uuid; v_all uuid; v_ws uuid; v_dm1 uuid; v_dm2 uuid; v_dm3 uuid; v_tt uuid; v_m uuid; v_t timestamptz;
  v_day date := current_date;
  r record;
begin
  insert into public.team_chats (kind, title, created_by, created_at, last_message_at) values ('group', 'Продажи', v_admin, timestamptz '2026-12-09 18:00+05', now()) returning id into v_sales;
  insert into public.team_chats (kind, title, created_by, created_at, last_message_at) values ('group', 'Все сотрудники', v_admin, timestamptz '2026-12-09 18:05+05', now()) returning id into v_all;
  insert into public.team_chats (kind, title, created_by, created_at, last_message_at) values ('group', 'Цех и замеры', v_admin, timestamptz '2026-12-09 18:10+05', now()) returning id into v_ws;
  insert into public.team_chats (kind, direct_key, created_by, created_at, last_message_at)
  values ('direct', least(v_admin, v_alia)::text || ':' || greatest(v_admin, v_alia)::text, v_admin, timestamptz '2026-12-10 09:40+05', now()) returning id into v_dm1;
  insert into public.team_chats (kind, direct_key, created_by, created_at, last_message_at)
  values ('direct', least(v_alia, v_nurzhan)::text || ':' || greatest(v_alia, v_nurzhan)::text, v_alia, timestamptz '2026-12-11 11:00+05', now()) returning id into v_dm2;
  insert into public.team_chats (kind, direct_key, created_by, created_at, last_message_at)
  values ('direct', least(v_dmitry, v_sergey)::text || ':' || greatest(v_dmitry, v_sergey)::text, v_dmitry, timestamptz '2026-12-12 15:20+05', now()) returning id into v_dm3;

  insert into public.team_chat_members (chat_id, profile_id, added_by, joined_at)
  select v_sales, u, v_admin, timestamptz '2026-12-09 18:00+05' from unnest(array[v_admin, v_alia, v_dmitry, v_zhanna, v_timur]) u
  union all select v_all, u, v_admin, timestamptz '2026-12-09 18:05+05' from unnest(array[v_admin, v_alia, v_dmitry, v_zhanna, v_timur, v_sergey, v_erbolat, v_nurzhan, v_oleg]) u
  union all select v_ws, u, v_admin, timestamptz '2026-12-09 18:10+05' from unnest(array[v_admin, v_sergey, v_erbolat, v_nurzhan, v_oleg, v_alia]) u
  union all select v_dm1, u, v_admin, timestamptz '2026-12-10 09:40+05' from unnest(array[v_admin, v_alia]) u
  union all select v_dm2, u, v_alia, timestamptz '2026-12-11 11:00+05' from unnest(array[v_alia, v_nurzhan]) u
  union all select v_dm3, u, v_dmitry, timestamptz '2026-12-12 15:20+05' from unnest(array[v_dmitry, v_sergey]) u;

  -- системные сообщения о создании групп
  insert into public.team_messages (chat_id, author_id, kind, body, created_at) values
    (v_sales, null, 'system', pg_temp.sname(v_admin) || ' создал(а) группу «Продажи»', timestamptz '2026-12-09 18:00+05'),
    (v_all, null, 'system', pg_temp.sname(v_admin) || ' создал(а) группу «Все сотрудники»', timestamptz '2026-12-09 18:05+05'),
    (v_ws, null, 'system', pg_temp.sname(v_admin) || ' создал(а) группу «Цех и замеры»', timestamptz '2026-12-09 18:10+05');

  -- задачи из чата: каждому своя, общая на двоих, одному человеку
  insert into public.team_tasks (chat_id, mode, title, description, due_at, created_by, created_at)
  values (v_sales, 'each', 'Обзвонить клиентов без ответа за неделю', 'Пройтись по сделкам «Коммерческое отправлено» без ответа больше 5 дней',
          pg_temp.at(current_date + 1, 18, 0), v_admin, timestamptz '2026-12-17 10:00+05') returning id into v_tt;
  insert into public.tasks (assignee_id, kind, title, description, due_at, status, completed_at, completed_by, created_by, created_at, updated_at, team_task_id)
  select u, 'other', 'Обзвонить клиентов без ответа за неделю', 'Пройтись по сделкам «Коммерческое отправлено» без ответа больше 5 дней',
         pg_temp.at(current_date + 1, 18, 0), case when u = v_dmitry then 'done' else 'open' end::public.task_status,
         case when u = v_dmitry then timestamptz '2026-12-18 16:40+05' end, case when u = v_dmitry then v_dmitry end, v_admin,
         timestamptz '2026-12-17 10:00+05', timestamptz '2026-12-17 10:00+05', v_tt
  from unnest(array[v_alia, v_dmitry, v_zhanna, v_timur]) u;
  insert into team_msgs values (v_sales, v_admin, 'task', (select title from public.team_tasks where id = v_tt), v_tt, timestamptz '2026-12-17 10:00+05');

  insert into public.team_tasks (chat_id, mode, title, description, due_at, created_by, created_at)
  values (v_all, 'shared', 'Подготовить шоурум к новогодней акции', 'Расставить образцы новых покрытий, обновить ценники',
          pg_temp.at(current_date + 2, 17, 0), v_admin, timestamptz '2026-12-19 11:30+05') returning id into v_tt;
  insert into public.tasks (assignee_id, kind, title, description, due_at, status, created_by, created_at, updated_at, team_task_id)
  select u, 'other', 'Подготовить шоурум к новогодней акции', 'Расставить образцы новых покрытий, обновить ценники', pg_temp.at(current_date + 2, 17, 0),
         'open', v_admin, timestamptz '2026-12-19 11:30+05', timestamptz '2026-12-19 11:30+05', v_tt from unnest(array[v_alia, v_zhanna]) u;
  insert into team_msgs values (v_all, v_admin, 'task', (select title from public.team_tasks where id = v_tt), v_tt, timestamptz '2026-12-19 11:30+05');

  insert into public.team_tasks (chat_id, mode, title, description, due_at, created_by, created_at)
  values (v_dm3, 'single', 'Прислать фото готовых полотен с эмалью', 'Клиент просит фото до отгрузки', pg_temp.at(current_date, 17, 0), v_dmitry,
          timestamptz '2026-12-20 10:15+05') returning id into v_tt;
  insert into public.tasks (assignee_id, kind, title, description, due_at, status, created_by, created_at, updated_at, team_task_id)
  values (v_sergey, 'other', 'Прислать фото готовых полотен с эмалью', 'Клиент просит фото до отгрузки', pg_temp.at(current_date, 17, 0), 'open', v_dmitry,
          timestamptz '2026-12-20 10:15+05', timestamptz '2026-12-20 10:15+05', v_tt);
  insert into team_msgs values (v_dm3, v_dmitry, 'task', (select title from public.team_tasks where id = v_tt), v_tt, timestamptz '2026-12-20 10:15+05');

  -- переписка
  insert into team_msgs select chat, author, 'text', body, null::uuid, at from (values
    (v_all, v_admin, timestamptz '2026-12-09 18:20+05', 'Коллеги, теперь общаемся здесь: личные чаты, группы, фото и задачи прямо из чата 👍'),
    (v_all, v_alia, timestamptz '2026-12-09 18:24+05', 'Удобно! Наконец-то не в личном WhatsApp'),
    (v_all, v_sergey, timestamptz '2026-12-09 18:31+05', 'Цех на связи'),
    (v_sales, v_admin, timestamptz '2026-12-10 09:05+05', 'Доброе утро! Планёрка в 9:30, у кого есть горящие сделки — подготовьте статус.'),
    (v_sales, v_dmitry, timestamptz '2026-12-10 09:12+05', 'У меня две предоплаты сегодня ожидаются, отпишусь'),
    (v_dm1, v_admin, timestamptz '2026-12-10 09:41+05', 'Алия, по крупному объекту на Достык — клиент подтвердил шоурум?'),
    (v_dm1, v_alia, timestamptz '2026-12-10 09:47+05', 'Да, в субботу в 12:00 приедут с дизайнером'),
    (v_ws, v_nurzhan, timestamptz '2026-12-10 16:20+05', 'Замер в Самале сделал, бланк заполнил. Проёмы разные по высоте, учтите'),
    (v_ws, v_sergey, timestamptz '2026-12-10 16:35+05', 'Принял, посмотрю бланк'),
    (v_dm2, v_alia, timestamptz '2026-12-11 11:01+05', 'Нуржан, сможешь завтра в 15:00 замер на Сатпаева?'),
    (v_dm2, v_nurzhan, timestamptz '2026-12-11 11:09+05', 'Смогу, ставь'),
    (v_dm3, v_dmitry, timestamptz '2026-12-12 15:21+05', 'Сергей, по заказу с эмалью — успеваем к 25-му?'),
    (v_dm3, v_sergey, timestamptz '2026-12-12 15:40+05', 'Покраска в понедельник, к 25-му успеваем, если клиент не поменяет цвет'),
    (v_sales, v_zhanna, timestamptz '2026-12-15 10:02+05', 'Клиенты Марии все у меня, по трём жду ответа после КП'),
    (v_sales, v_admin, timestamptz '2026-12-16 17:45+05', 'Отличная неделя, план по предоплатам выполнили на 92% 💪'),
    (v_sales, v_admin, timestamptz '2026-12-17 10:01+05', 'Каждому своя задача — отметьте, когда пройдёте свой список'),
    (v_sales, v_dmitry, timestamptz '2026-12-18 16:41+05', 'Свой список прошёл, двое готовы к замеру'),
    (v_all, v_admin, timestamptz '2026-12-18 12:00+05', '31 декабря короткий день до 15:00, со 2 января работаем в обычном режиме'),
    (v_ws, v_erbolat, timestamptz '2026-12-19 14:10+05', 'Кромкооблицовочный станок обслужили, работает'),
    (v_dm3, v_sergey, timestamptz '2026-12-20 10:30+05', 'Сделаю после обеда'),
    (v_sales, v_timur, now() - interval '2 hours', 'Кто может подменить меня на звонках с 16 до 17?'),
    (v_sales, v_alia, now() - interval '100 minutes', 'Я подменю'),
    (v_dm1, v_admin, now() - interval '40 minutes', 'Скинь, пожалуйста, итоги по своим сделкам за неделю до конца дня')
  ) x(chat, author, at, body);

  -- в базу — строго по времени (порядок сообщений в чате идёт по seq)
  for r in select * from team_msgs where at <= now() order by at loop
    insert into public.team_messages (chat_id, author_id, kind, body, team_task_id, client_msg_id, created_at)
    values (r.chat, r.author, r.kind, r.body, r.task, gen_random_uuid(), r.at);
  end loop;

  insert into public.notifications (user_id, kind, task_id, title, body, link, dedupe_key, created_at)
  select t.assignee_id, 'team_task', t.id, 'Задача из чата: ' || left(t.title, 150), pg_temp.sname(t.created_by), '/team?c=' || tt.chat_id,
         'tt:' || tt.id || ':' || t.assignee_id, t.created_at
  from public.tasks t join public.team_tasks tt on tt.id = t.team_task_id;

  -- время последнего сообщения и прочитанное (у каждого непрочитано одно-два последних)
  update public.team_chats c set last_message_at = m.at from (select chat_id, max(created_at) at from public.team_messages group by chat_id) m where m.chat_id = c.id;
  update public.team_chat_members cm set last_read_seq = coalesce((
    select max(seq) from public.team_messages m where m.chat_id = cm.chat_id and (m.author_id = cm.profile_id or m.created_at < now() - interval '1 day')), 0);
end
$team$;

-- ── ERP: оклады, авансы, планы, расходы, станки ──
insert into public.erp_compensation (employee_id, effective_from, base_salary, commission_percent, commission_basis, note, created_by, created_at)
select s.id, date '2026-09-01', x.base, x.pct, 'payments', x.note, pg_temp.sid('admin'), timestamptz '2026-09-01 10:00+05'
from st s join (values ('alia', 180000, 3.0, 'Старший менеджер'), ('dmitry', 160000, 3.0, null), ('zhanna', 160000, 3.0, null),
                       ('timur', 150000, 2.5, 'Испытательный срок до 01.12'), ('maria', 150000, 3.0, null),
                       ('sergey', 320000, 0, 'Начальник цеха'), ('erbolat', 260000, 0, null), ('nurzhan', 200000, 0, null), ('oleg', 190000, 0, null))
  x(k, base, pct, note) on x.k = s.k;

insert into public.erp_advances (employee_id, paid_on, amount, comment, created_by, created_at)
select pg_temp.sid(k), d, a, 'Аванс', pg_temp.sid('admin'), pg_temp.at(d, 12, 0)
from (values ('dmitry', date '2026-10-15', 50000), ('nurzhan', date '2026-10-20', 40000), ('erbolat', date '2026-11-14', 60000),
             ('zhanna', date '2026-12-10', 50000), ('oleg', date '2026-12-12', 30000)) x(k, d, a);

insert into public.erp_plans (scope, employee_id, period_month, metric, target, title, tiers, created_by, created_at)
select 'employee', s.id, m.month, p.metric,
       round(case p.metric when 'revenue_won' then m.revenue when 'deals_won' then m.deals else m.payments end
             * (case when s.k = 'timur' then 0.7 else 1 end), case when p.metric = 'deals_won' then 0 else -5 end),
       p.title, p.tiers::jsonb, pg_temp.sid('admin'), (m.month - 3)::timestamp at time zone 'Asia/Almaty'
from st s
-- планы растут вместе с продажами: первые месяцы — разгон (сделки доходят до «успешно» через 1–2 месяца)
cross join (values (date '2026-09-01', 1000000, 1, 1500000), (date '2026-10-01', 2000000, 2, 5000000),
                   (date '2026-11-01', 5000000, 4, 11000000), (date '2026-12-01', 8000000, 5, 12000000)) m(month, revenue, deals, payments)
cross join (values ('revenue_won', 'Выручка', '[{"threshold_percent":100,"reward_kind":"fixed","reward_value":50000},{"threshold_percent":120,"reward_kind":"fixed","reward_value":100000}]'),
                   ('deals_won', 'Успешные сделки', '[{"threshold_percent":100,"reward_kind":"fixed","reward_value":30000}]'),
                   ('payments', 'Поступления', '[{"threshold_percent":100,"reward_kind":"percent","reward_value":0.5}]')) p(metric, title, tiers)
where s.k in ('alia','dmitry','zhanna','timur','maria')
  and (s.k <> 'timur' or m.month >= date '2026-10-01') and (s.k <> 'maria' or m.month <= date '2026-11-01');

insert into public.erp_plans (scope, period_month, metric, target, title, tiers, created_by, created_at)
select 'sales_team', m.month, 'leads_received', 80, 'Лиды на отдел', '[{"threshold_percent":100,"reward_kind":"fixed","reward_value":20000}]'::jsonb,
       pg_temp.sid('admin'), (m.month - 3)::timestamp at time zone 'Asia/Almaty'
from (values (date '2026-10-01'), (date '2026-11-01'), (date '2026-12-01')) m(month)
union all
select 'workshop', m.month, 'doors_produced', 90, 'Изготовлено дверей', '[{"threshold_percent":100,"reward_kind":"fixed","reward_value":40000}]'::jsonb,
       pg_temp.sid('admin'), (m.month - 3)::timestamp at time zone 'Asia/Almaty'
from (values (date '2026-09-01'), (date '2026-10-01'), (date '2026-11-01'), (date '2026-12-01')) m(month);

insert into public.erp_expenses (category_id, spent_on, amount, comment, created_by, created_at)
select c.id, x.d, x.amount, x.comment, pg_temp.sid('admin'), pg_temp.at(x.d, 11, 0)
from (
  select 'rent_office' code, m::date + 2 as d, 450000::numeric amount, 'Аренда шоурума и офиса' comment from generate_series(date '2026-09-01', date '2026-12-01', interval '1 month') m
  union all select 'rent_workshop', m::date + 3, 820000, 'Аренда цеха' from generate_series(date '2026-09-01', date '2026-12-01', interval '1 month') m
  union all select 'utilities_office', (m + interval '1 month' + interval '9 days')::date, 55000 + pg_temp.ri(0, 25) * 1000, 'Свет, вода, интернет'
    from generate_series(date '2026-09-01', date '2026-11-01', interval '1 month') m
  union all select 'utilities_workshop', (m + interval '1 month' + interval '9 days')::date, 160000 + pg_temp.ri(0, 60) * 1000, 'Электроэнергия цеха'
    from generate_series(date '2026-09-01', date '2026-11-01', interval '1 month') m
  union all select 'other', m::date + 14, 600000, 'Реклама в Instagram' from generate_series(date '2026-09-01', date '2026-12-01', interval '1 month') m
  union all select 'other', m::date + 6, 150000, 'Размещение в 2ГИС' from generate_series(date '2026-09-01', date '2026-12-01', interval '1 month') m
  union all select 'other', m::date + 19, 280000 + pg_temp.ri(0, 80) * 1000, 'Транспорт: доставка дверей' from generate_series(date '2026-09-01', date '2026-12-01', interval '1 month') m
  -- материалы закупаются под заказы: ~40% поступлений месяца, три закупки в месяц
  union all select 'other', m::date + d.dd,
         round(0.40 * (select coalesce(sum(p.amount), 0) from public.deal_payments p where p.paid_on >= m::date and p.paid_on < (m + interval '1 month')::date) / 3, -3),
         pg_temp.pick(array['Материалы: МДФ и плиты', 'Материалы: шпон и экошпон', 'Материалы: краска и грунт', 'Фурнитура: петли, замки, ручки'])
    from generate_series(date '2026-09-01', date '2026-12-01', interval '1 month') m cross join (values (3), (10), (17)) d(dd)
  union all select 'other', date '2026-10-21', 145000, 'Образцы покрытий для шоурума'
  union all select 'other', date '2026-11-27', 98000, 'Ремонт погрузчика'
) x join public.erp_expense_categories c on c.code = x.code
where x.d <= current_date and x.amount > 0;

do $erp$
declare v_admin uuid := pg_temp.sid('admin'); m1 uuid; m2 uuid; m3 uuid; m4 uuid; p uuid;
begin
  insert into public.erp_machines (name, note, sort, created_by, created_at) values ('Форматно-раскроечный станок', 'Распил МДФ и плит', 10, v_admin, timestamptz '2026-09-01 10:00+05') returning id into m1;
  insert into public.erp_machines (name, note, sort, created_by, created_at) values ('Кромкооблицовочный станок', null, 20, v_admin, timestamptz '2026-09-01 10:00+05') returning id into m2;
  insert into public.erp_machines (name, note, sort, created_by, created_at) values ('Фрезерный станок с ЧПУ', 'Фрезеровка полотен', 30, v_admin, timestamptz '2026-09-01 10:00+05') returning id into m3;
  insert into public.erp_machines (name, note, sort, created_by, created_at) values ('Покрасочная камера', null, 40, v_admin, timestamptz '2026-09-01 10:00+05') returning id into m4;
  insert into public.erp_machine_parts (machine_id, name, resource_kind, resource_total, installed_on, created_by, created_at) values
    (m1, 'Основная пила', 'doors', 400, date '2026-09-01', v_admin, timestamptz '2026-09-01 10:00+05'),
    (m1, 'Подрезная пила', 'doors', 600, date '2026-09-01', v_admin, timestamptz '2026-09-01 10:00+05'),
    (m2, 'Фрезы-циклёвки', 'days', 60, date '2026-11-02', v_admin, timestamptz '2026-11-02 10:00+05'),
    (m3, 'Концевые фрезы', 'doors', 250, date '2026-10-15', v_admin, timestamptz '2026-10-15 10:00+05'),
    (m4, 'Фильтры камеры', 'days', 30, date '2026-12-01', v_admin, timestamptz '2026-12-01 10:00+05');
  insert into public.erp_machine_events (machine_id, part_id, kind, occurred_on, note, actor_id, created_at)
  select machine_id, id, 'installed', installed_on, null, v_admin, created_at from public.erp_machine_parts;
  select id into p from public.erp_machine_parts where name = 'Фрезы-циклёвки';
  insert into public.erp_machine_events (machine_id, part_id, kind, occurred_on, note, actor_id, created_at)
  values (m2, p, 'serviced', date '2026-12-19', 'Заточка, чистка узла', pg_temp.sid('erbolat'), timestamptz '2026-12-19 14:00+05');
  insert into public.erp_machine_events (machine_id, part_id, kind, occurred_on, note, actor_id, created_at)
  values (m4, null, 'note', date '2026-11-20', 'Проверка вентиляции — без замечаний', pg_temp.sid('sergey'), timestamptz '2026-11-20 16:00+05');
end
$erp$;

-- ── журнал действий: входы сотрудников за две недели ──
insert into public.audit_log (occurred_at, actor_id, actor_kind, action, ip, user_agent, meta)
select pg_temp.at(g.day, 8, 45) + make_interval(mins => pg_temp.ri(0, 50)), s.id, 'user', 'auth.login_succeeded', ('10.0.0.' || pg_temp.ri(2, 60))::inet,
       pg_temp.pick(array['Mozilla/5.0 (Macintosh; Intel Mac OS X 15_2) Chrome/131.0', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1',
                          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0']), '{}'::jsonb
from st s cross join lateral (select d::date as day from generate_series(current_date - 14, current_date, interval '1 day') d) g
where s.k <> 'maria' and extract(isodow from g.day) < 7 and random() < 0.7
  and pg_temp.at(g.day, 9, 40) < now();
insert into public.audit_log (occurred_at, actor_id, actor_kind, action, table_name, record_id, meta) values
  (timestamptz '2026-11-14 18:00+05', pg_temp.sid('admin'), 'user', 'deals.transferred', 'profiles', pg_temp.sid('maria')::text,
   jsonb_build_object('to', pg_temp.sid('zhanna'), 'count', (select count(*) from public.deal_events where kind = 'owner_changed' and occurred_at = timestamptz '2026-11-14 18:00+05'))),
  (timestamptz '2026-11-14 18:30+05', pg_temp.sid('admin'), 'user', 'user.deactivated', 'profiles', pg_temp.sid('maria')::text, '{}'::jsonb),
  (timestamptz '2026-12-09 18:00+05', pg_temp.sid('admin'), 'user', 'team.group_created', 'team_chats', null, jsonb_build_object('title', 'Продажи')),
  (timestamptz '2026-12-09 18:05+05', pg_temp.sid('admin'), 'user', 'team.group_created', 'team_chats', null, jsonb_build_object('title', 'Все сотрудники')),
  (timestamptz '2026-12-09 18:10+05', pg_temp.sid('admin'), 'user', 'team.group_created', 'team_chats', null, jsonb_build_object('title', 'Цех и замеры'));

-- ушедшая сотрудница: отключена 14.11 (её закрытые сделки и оплаты остаются за ней в отчётах)
update public.profiles set active = false, deactivated_at = timestamptz '2026-11-14 18:30+05', auto_assign = false where email = 'maria@demo.local';

-- закрытые месяцы зарплаты (сентябрь–ноябрь): считает сама база по оплатам и планам
do $pay$
declare r record; m date;
begin
  for r in select id from public.profiles where email like '%@demo.local' and role = 'manager' loop
    foreach m in array array[date '2026-09-01', date '2026-10-01', date '2026-11-01'] loop
      continue when not exists (select 1 from public.erp_compensation c where c.employee_id = r.id);
      continue when r.id = (select id from public.profiles where email = 'timur@demo.local') and m < date '2026-10-01';
      perform public.svc_erp_close_payslip((select id from public.profiles where email = 'admin@demo.local'), r.id, m);
    end loop;
  end loop;
end
$pay$;

commit;

select 'Сделок: ' || (select count(*) from public.deals) || ', клиентов: ' || (select count(*) from public.contacts)
    || ', оплат: ' || (select count(*) from public.deal_payments) || ', замеров: ' || (select count(*) from public.measurements)
    || ', звонков: ' || (select count(*) from public.calls) || ', сообщений WhatsApp: ' || (select count(*) from public.chat_messages)
    || ', задач: ' || (select count(*) from public.tasks) || ', расчётных листов: ' || (select count(*) from public.erp_payslips) as "DEMO CRM";
