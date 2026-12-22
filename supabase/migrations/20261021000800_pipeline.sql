-- Воронка и этапы. Системные этапы (с кодом и is_system) нельзя удалить и перекодировать: на них завязана автоматика.

create table public.pipelines (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  is_default boolean not null default false,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index pipelines_one_default on public.pipelines (is_default) where is_default;

create table public.pipeline_stages (
  id uuid primary key default gen_random_uuid(),
  pipeline_id uuid not null references public.pipelines (id) on delete restrict,
  code text check (code ~ '^[a-z][a-z_]{1,39}$'),
  name text not null check (char_length(name) between 1 and 60),
  color_key text not null default 'slate'
    check (color_key in ('slate', 'blue', 'sky', 'teal', 'green', 'lime', 'amber', 'orange', 'red', 'violet')),
  sort int not null,
  kind public.stage_kind not null default 'open',
  is_system boolean not null default false,
  archived_at timestamptz,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (pipeline_id, code),
  unique (pipeline_id, id)
);

create unique index pipeline_stages_one_won on public.pipeline_stages (pipeline_id) where kind = 'won' and archived_at is null;
create unique index pipeline_stages_one_lost on public.pipeline_stages (pipeline_id) where kind = 'lost' and archived_at is null;
create index pipeline_stages_sort_idx on public.pipeline_stages (pipeline_id, sort);

create trigger pipeline_stages_touch before update on public.pipeline_stages
  for each row execute function app.tg_touch_updated_at();
create trigger pipeline_stages_version before update on public.pipeline_stages
  for each row execute function app.tg_bump_version();
create trigger pipeline_stages_no_delete before delete on public.pipeline_stages
  for each row execute function app.tg_no_delete();
create trigger pipelines_no_delete before delete on public.pipelines
  for each row execute function app.tg_no_delete();

create table public.lost_reasons (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(name) between 1 and 80),
  sort int not null default 100,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

create trigger lost_reasons_no_delete before delete on public.lost_reasons
  for each row execute function app.tg_no_delete();

-- Начальная воронка DEMO. Названия и цвета руководитель меняет в настройках.
with p as (
  insert into public.pipelines (name, is_default) values ('Продажи', true) returning id
)
insert into public.pipeline_stages (pipeline_id, code, name, color_key, sort, kind, is_system)
select p.id, s.code, s.name, s.color_key, s.sort, s.kind::public.stage_kind, s.is_system
from p, (values
  ('new',                   'Новая заявка',          'blue',   10,  'open', true),
  ('consult',               'Консультация / расчёт', 'sky',    20,  'open', false),
  ('awaiting_prepayment',   'Ждём предоплату',       'amber',  30,  'open', false),
  ('prepaid',               'Предоплата получена',   'teal',   40,  'open', true),
  ('measurement_scheduled', 'Замер назначен',        'violet', 50,  'open', true),
  ('measured',              'Замер выполнен',        'green',  60,  'open', true),
  ('production',            'В производстве',        'orange', 70,  'open', false),
  ('ready',                 'Готово к установке',    'lime',   80,  'open', false),
  ('installation',          'Установка',             'slate',  90,  'open', false),
  ('won',                   'Завершено',             'green',  100, 'won',  true),
  ('lost',                  'Отказ',                 'red',    110, 'lost', true)
) as s(code, name, color_key, sort, kind, is_system);

insert into public.lost_reasons (name, sort) values
  ('Дорого', 10),
  ('Купили у конкурентов', 20),
  ('Не устроили сроки', 30),
  ('Передумали', 40),
  ('Не выходит на связь', 50),
  ('Другое', 90),
  ('Не указана (из amoCRM)', 999);

-- Защита системных этапов: код, тип и признак системности неизменны, архивировать нельзя.
-- (Проверку «в этапе есть открытые сделки» добавляет миграция deals — там функция пересоздаётся.)
create or replace function app.tg_pipeline_stages_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.is_system and (
       new.code is distinct from old.code
       or new.kind <> old.kind
       or new.is_system <> old.is_system
       or new.archived_at is not null
     ) then
    raise exception 'guard:system_stage' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create trigger pipeline_stages_guard before update on public.pipeline_stages
  for each row execute function app.tg_pipeline_stages_guard();
