-- Бланк замера v3 (18.11): ширина стены, размеры фрамуги/наличника/добора, петли числом, кромка «Эмаль», фото дверей.
-- Фото двери — файл сделки (kind = door) со ссылкой на замер: видит тот, кто видит сделку, и замерщик своего замера.
-- Используются данные 001–006: b1 (менеджер), c1 (замерщик), замер c1 из 006.

create temp table mv (k text primary key, v uuid);
grant all on mv to authenticated, service_role;

do $$
begin
  assert app.valid_measurement_doors('[{"wall_width_mm": 120, "hinges": 6, "edge": "enamel",
    "transom": "one_sided", "transom_height_mm": 400, "transom_width_mm": 900,
    "casing": "both_sides", "casing_width_mm": 100, "casing_height_mm": 2300,
    "extension_left_mm": 280, "extension_height_mm": 2150,
    "files": ["11111111-1111-4111-8111-111111111111"]}]'), 'полная дверь v3';
  assert not app.valid_measurement_doors('[{"hinges": 21}]'), 'петель не больше 20';
  assert not app.valid_measurement_doors('[{"hinges": 0}]'), 'петель хотя бы одна';
  assert not app.valid_measurement_doors('[{"transom": "none", "transom_width_mm": 900}]'), 'ширина фрамуги без фрамуги';
  assert not app.valid_measurement_doors('[{"casing": "none", "casing_height_mm": 2300}]'), 'высота наличника без наличника';
  assert not app.valid_measurement_doors('[{"extension_height_mm": 2000}]'), 'высота добора без добора';
  assert not app.valid_measurement_doors('[{"files": ["не-id"]}]'), 'в файлах — только id';
  assert not app.valid_measurement_doors('[{"wall_width_mm": 20}]'), 'стена тоньше 50 мм';
end $$;

set role service_role;
do $$ begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('request.headers', '{"x-actor-kind":"user","x-actor-id":"00000000-0000-0000-0000-0000000000c1"}', false);
end $$;

do $$
declare
  c1 constant uuid := '00000000-0000-0000-0000-0000000000c1';
  b1 constant uuid := '00000000-0000-0000-0000-0000000000b1';
  m record;
  v_other uuid;
  v_file uuid;
  v_upload uuid;
begin
  select id, deal_id into m from public.measurements where measurer_id = c1 and status <> 'pending' order by created_at limit 1;
  assert m.id is not null, 'есть замер замерщика c1';
  select id into v_other from public.deals where id <> m.deal_id limit 1;

  insert into public.deal_files (deal_id, measurement_id, kind, storage_path, mime, size_bytes, uploaded_by)
  values (m.deal_id, m.id, 'door', 'deal/x/measurement/door-1.jpg', 'image/jpeg', 100, c1) returning id into v_file;
  insert into public.deal_files (deal_id, kind, storage_path, mime, size_bytes, uploaded_by)
  values (m.deal_id, 'upload', 'deal/x/upload-1.jpg', 'image/jpeg', 100, b1) returning id into v_upload;
  insert into mv values ('measurement', m.id), ('door_file', v_file), ('upload', v_upload);

  -- фото двери — только к замеру этой же сделки; у фото двери обязательно есть замер
  begin
    insert into public.deal_files (deal_id, measurement_id, kind, storage_path, mime, size_bytes, uploaded_by)
    values (v_other, m.id, 'door', 'deal/x/measurement/wrong.jpg', 'image/jpeg', 100, c1);
    raise exception 'фото двери к чужой сделке';
  exception when raise_exception then
    if sqlerrm <> 'guard:door_file_measurement' then raise; end if;
  end;
  begin
    insert into public.deal_files (deal_id, kind, storage_path, mime, size_bytes, uploaded_by)
    values (m.deal_id, 'door', 'deal/x/measurement/no-m.jpg', 'image/jpeg', 100, c1);
    raise exception 'фото двери без замера';
  exception when check_violation then null;
  end;
  begin
    update public.deal_files set measurement_id = null, kind = 'upload' where id = v_file;
    raise exception 'фото двери отвязали от замера';
  exception when raise_exception then
    if sqlerrm <> 'guard:immutable' then raise; end if;
  end;
end $$;
reset role;

-- замерщик видит фото дверей своего замера, но не обычные файлы сделки
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
begin
  assert exists (select 1 from public.deal_files where id = (select v from mv where k = 'door_file')), 'замерщик видит фото своей двери';
  assert not exists (select 1 from public.deal_files where id = (select v from mv where k = 'upload')), 'а обычные файлы сделки — нет';
end $$;
reset role;

select 'measurement v3: ok' as result;
