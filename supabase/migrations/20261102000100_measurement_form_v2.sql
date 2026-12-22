-- Бланк замера, версия 2 — ближе к бумажному бланку замерщика: створки (одна/две), высота фрамуги,
-- добор по сторонам проёма (слева/сверху/справа — числа у П-образного эскиза), ширина наличника.
-- Старый ключ extension_mm (один добор на все стороны) больше не принимается: в базе нет ни одного бланка
-- с дверями, а черновики из браузера приложение раскладывает по сторонам само (parseDoors).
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
                   'transom', 'transom_height_mm',
                   'extension_left_mm', 'extension_top_mm', 'extension_right_mm',
                   'casing', 'casing_width_mm', 'hinges',
                   'handle', 'mechanism', 'thumbturn', 'cylinder', 'edge', 'edge_color', 'coatings', 'code', 'notes') then
        return false;
      end if;
    end loop;
    if not (
      app.j_text(d -> 'room', 80) and app.j_text(d -> 'code', 80) and app.j_text(d -> 'notes', 500)
      and app.j_int(d -> 'width_mm', 200, 4000) and app.j_int(d -> 'height_mm', 500, 5000)
      and app.j_int(d -> 'ceiling_mm', 1500, 10000)
      and app.j_int(d -> 'leaves', 1, 2)
      and app.j_int(d -> 'transom_height_mm', 50, 3000)
      and app.j_int(d -> 'extension_left_mm', 1, 1000) and app.j_int(d -> 'extension_top_mm', 1, 1000)
      and app.j_int(d -> 'extension_right_mm', 1, 1000)
      and app.j_int(d -> 'casing_width_mm', 30, 300)
      and app.j_int(d -> 'hinges', 2, 4)
      and app.j_enum(d -> 'opening', array['left_in', 'right_in', 'left_out', 'right_out'])
      and app.j_enum(d -> 'transom', array['none', 'one_sided', 'two_sided'])
      and app.j_enum(d -> 'casing', array['none', 'one_side', 'both_sides'])
      and app.j_enum(d -> 'edge', array['aluminum', 'veneer'])
      and app.j_enum(d -> 'edge_color', array['black', 'gray', 'gold'])
      and app.j_bool(d -> 'handle') and app.j_bool(d -> 'mechanism') and app.j_bool(d -> 'thumbturn') and app.j_bool(d -> 'cylinder')
    ) then
      return false;
    end if;
    -- цвет — только у алюминиевой кромки, высота — только у фрамуги, ширина — только у наличника
    if (d ->> 'edge_color') is not null and (d ->> 'edge') is distinct from 'aluminum' then
      return false;
    end if;
    if (d ->> 'transom_height_mm') is not null and coalesce(d ->> 'transom', 'none') = 'none' then
      return false;
    end if;
    if (d ->> 'casing_width_mm') is not null and coalesce(d ->> 'casing', 'none') = 'none' then
      return false;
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

-- новые бланки — второй версии (поле справочное: по нему видно, по какому бланку снимали замер)
alter table public.measurements alter column form_version set default 2;
