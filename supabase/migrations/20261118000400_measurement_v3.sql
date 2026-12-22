-- Бланк замера, версия 3 (просьба замерщиков 18.11):
--  • ширина стены; фрамуга — высота и ширина; наличник — ширина и высота; добор — ширина и высота;
--  • петли — любое число от 1 до 20 (не только 2, 3, 4);
--  • кромка «Эмаль»;
--  • фото и файлы к каждой двери: замерщик прикрепляет их прямо в бланке. Это файлы сделки (тот же склад) с пометкой
--    «дверь замера» (kind = door) и ссылкой на замер; в двери хранится список их id. Копия двери ссылается на те же файлы.
--    Видит их тот, кто видит сделку, и замерщик своего замера.

create or replace function app.valid_measurement_doors(p jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  d jsonb;
  k text;
  c jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 200 then
    return false;
  end if;
  for d in select value from jsonb_array_elements(p) loop
    if jsonb_typeof(d) <> 'object' then
      return false;
    end if;
    for k in select jsonb_object_keys(d) loop
      if k not in ('room', 'width_mm', 'height_mm', 'ceiling_mm', 'leaves', 'opening',
                   'wall_width_mm', 'transom', 'transom_height_mm', 'transom_width_mm',
                   'extension_left_mm', 'extension_top_mm', 'extension_right_mm', 'extension_height_mm',
                   'casing', 'casing_width_mm', 'casing_height_mm', 'hinges',
                   'handle', 'mechanism', 'thumbturn', 'cylinder', 'edge', 'edge_color', 'coatings', 'code', 'notes', 'files') then
        return false;
      end if;
    end loop;
    if not (
      app.j_text(d -> 'room', 80) and app.j_text(d -> 'code', 80) and app.j_text(d -> 'notes', 500)
      and app.j_int(d -> 'width_mm', 200, 4000) and app.j_int(d -> 'height_mm', 500, 5000)
      and app.j_int(d -> 'ceiling_mm', 1500, 10000)
      and app.j_int(d -> 'wall_width_mm', 50, 1000)
      and app.j_int(d -> 'leaves', 1, 2)
      and app.j_int(d -> 'transom_height_mm', 50, 3000)
      and app.j_int(d -> 'transom_width_mm', 100, 4000)
      and app.j_int(d -> 'extension_left_mm', 1, 1000) and app.j_int(d -> 'extension_top_mm', 1, 1000)
      and app.j_int(d -> 'extension_right_mm', 1, 1000)
      and app.j_int(d -> 'extension_height_mm', 100, 5000)
      and app.j_int(d -> 'casing_width_mm', 30, 300)
      and app.j_int(d -> 'casing_height_mm', 100, 5000)
      and app.j_int(d -> 'hinges', 1, 20)
      and app.j_enum(d -> 'opening', array['left_in', 'right_in', 'left_out', 'right_out'])
      and app.j_enum(d -> 'transom', array['none', 'one_sided', 'two_sided'])
      and app.j_enum(d -> 'casing', array['none', 'one_side', 'both_sides'])
      and app.j_enum(d -> 'edge', array['aluminum', 'veneer', 'enamel'])
      and app.j_enum(d -> 'edge_color', array['black', 'gray', 'gold', 'champagne'])
      and app.j_bool(d -> 'handle') and app.j_bool(d -> 'mechanism') and app.j_bool(d -> 'thumbturn') and app.j_bool(d -> 'cylinder')
    ) then
      return false;
    end if;
    -- цвет — только у алюминиевой кромки, высота — только у фрамуги, ширина — только у наличника
    if (d ->> 'edge_color') is not null and (d ->> 'edge') is distinct from 'aluminum' then
      return false;
    end if;
    if ((d ->> 'transom_height_mm') is not null or (d ->> 'transom_width_mm') is not null) and coalesce(d ->> 'transom', 'none') = 'none' then
      return false;
    end if;
    if ((d ->> 'casing_width_mm') is not null or (d ->> 'casing_height_mm') is not null) and coalesce(d ->> 'casing', 'none') = 'none' then
      return false;
    end if;
    -- высота добора — только когда добор есть хотя бы с одной стороны
    if (d ->> 'extension_height_mm') is not null
       and (d ->> 'extension_left_mm') is null and (d ->> 'extension_top_mm') is null and (d ->> 'extension_right_mm') is null then
      return false;
    end if;
    -- фото и файлы двери: список id файлов сделки
    c := d -> 'files';
    if c is not null and jsonb_typeof(c) <> 'null' then
      if jsonb_typeof(c) <> 'array' or jsonb_array_length(c) > 20
         or exists (select 1 from jsonb_array_elements(c) x
                    where jsonb_typeof(x) <> 'string' or (x #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
        return false;
      end if;
    end if;
    c := d -> 'coatings';
    if c is not null and jsonb_typeof(c) <> 'null' then
      if jsonb_typeof(c) <> 'array' or jsonb_array_length(c) > 6
         or exists (select 1 from jsonb_array_elements(c) x
                    where jsonb_typeof(x) <> 'string' or (x #>> '{}') not in ('veneer', 'pvc', 'primer', 'paint', 'mirror', 'bamboo')) then
        return false;
      end if;
    end if;
  end loop;
  return true;
end
$$;

-- ── Файлы дверей замера ──
alter table public.deal_files add column measurement_id uuid references public.measurements (id);
alter table public.deal_files drop constraint if exists deal_files_kind_check;
alter table public.deal_files add constraint deal_files_kind_check check (kind in ('upload', 'quote', 'receipt', 'contract', 'door'));
alter table public.deal_files add constraint deal_files_door_check check ((kind = 'door') = (measurement_id is not null));
create index deal_files_measurement_idx on public.deal_files (measurement_id) where measurement_id is not null and deleted_at is null;

-- замер — той же сделки
create or replace function app.tg_deal_files_measurement() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.measurement_id is not null and not exists (
    select 1 from public.measurements m where m.id = new.measurement_id and m.deal_id = new.deal_id
  ) then
    raise exception 'guard:door_file_measurement' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger deal_files_measurement before insert on public.deal_files
  for each row execute function app.tg_deal_files_measurement();

-- к какому замеру файл — не меняется, как и всё остальное в файле (тот же текст, что у «КП» и чеков)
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
     or new.filename is distinct from old.filename or new.kind <> old.kind or new.payment_id is distinct from old.payment_id
     or new.measurement_id is distinct from old.measurement_id then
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

-- видит: кто видит сделку (чек, договор, КП — только тот, кто видит деньги); файлы дверей — ещё и замерщик своего замера
drop policy deal_files_select on public.deal_files;
create policy deal_files_select on public.deal_files for select to authenticated
  using (
    deleted_at is null
    and (
      (
        (kind in ('upload', 'door') or (select app.sees_money()))
        and ((select app.sees_all_deals()) or exists (select 1 from public.deals d where d.id = deal_files.deal_id))
      )
      or (kind = 'door' and exists (select 1 from public.measurements m where m.id = deal_files.measurement_id))
    )
  );
