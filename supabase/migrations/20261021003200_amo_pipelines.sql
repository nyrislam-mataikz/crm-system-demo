-- Базовая настройка по amoCRM DEMO (чтобы сотрудникам было привычно):
-- 1) этапы «Продаж» — названия и порядок как в amoCRM; системные этапы (предоплата, замер) остаются — на них автоматика;
-- 2) вторая воронка «Цех» — этапы производства как в amoCRM;
-- 3) причины отказа — как в amoCRM.
-- Код воронки (sales/workshop) нужен переносу из amoCRM и ссылкам «?pipeline=».

alter table public.pipelines add column code text unique check (code ~ '^[a-z][a-z_]{1,39}$');
alter table public.pipelines add column sort int not null default 100;
update public.pipelines set code = 'sales', sort = 10 where is_default;

-- ── Продажи ──
do $$
declare
  v_p uuid := (select id from public.pipelines where code = 'sales');
begin
  update public.pipeline_stages set name = 'Новая заявка', sort = 10 where pipeline_id = v_p and code = 'new';
  update public.pipeline_stages set name = 'Приняли в работу', sort = 20 where pipeline_id = v_p and code = 'consult';
  insert into public.pipeline_stages (pipeline_id, code, name, color_key, sort, kind, is_system) values
    (v_p, 'commercial', 'Коммерческое отправлено', 'sky', 30, 'open', false),
    (v_p, 'showroom_invite', 'Приглашаем в шоурум', 'lime', 40, 'open', false),
    (v_p, 'showroom_visited', 'Посетил шоурум', 'green', 50, 'open', false),
    (v_p, 'stairs', 'Лестница', 'slate', 60, 'open', false),
    (v_p, 'designer', 'Дизайнер', 'violet', 70, 'open', false);
  update public.pipeline_stages set sort = 80 where pipeline_id = v_p and code = 'awaiting_prepayment';
  update public.pipeline_stages set sort = 90 where pipeline_id = v_p and code = 'prepaid';
  update public.pipeline_stages set name = 'Назначен замер', sort = 100 where pipeline_id = v_p and code = 'measurement_scheduled';
  update public.pipeline_stages set name = 'Замер состоялся', sort = 110 where pipeline_id = v_p and code = 'measured';
  update public.pipeline_stages set name = 'Заказ получен → цех', sort = 120 where pipeline_id = v_p and code = 'production';
  -- готовность и установка теперь в воронке «Цех»
  update public.pipeline_stages set archived_at = now() where pipeline_id = v_p and code in ('ready', 'installation');
  update public.pipeline_stages set name = 'Успешно реализовано' where pipeline_id = v_p and code = 'won';
  update public.pipeline_stages set name = 'Закрыто и не реализовано' where pipeline_id = v_p and code = 'lost';
end
$$;

-- ── Цех ──
with p as (
  insert into public.pipelines (name, is_default, code, sort) values ('Цех', false, 'workshop', 20) returning id
)
insert into public.pipeline_stages (pipeline_id, code, name, color_key, sort, kind, is_system)
select p.id, s.code, s.name, s.color_key, s.sort, s.kind::public.stage_kind, s.is_system
from p, (values
  ('w_new',        'Новый заказ',                        'blue',   10,   'open', false),
  ('w_materials',  'Подготовка материалов',              'sky',    20,   'open', false),
  ('w_cutting',    'Распил деталей',                     'teal',   30,   'open', false),
  ('w_assembly',   'Сборка дверных полотен',             'violet', 40,   'open', false),
  ('w_prep_paint', 'Подготовка к покраске',              'slate',  50,   'open', false),
  ('w_painting',   'Заказ в малярке',                    'amber',  60,   'open', false),
  ('w_painted',    'Покраска завершена',                 'orange', 70,   'open', false),
  ('w_hardware',   'Установка фурнитуры и комплектация', 'lime',   80,   'open', false),
  ('w_quality',    'Проверка качества',                  'sky',    90,   'open', false),
  ('w_packed',     'Упаковано',                          'teal',   100,  'open', false),
  ('w_delivery',   'Доставка',                           'violet', 110,  'open', false),
  ('w_install',    'Установка',                          'orange', 120,  'open', false),
  ('w_paid',       '100% оплачено',                      'green',  130,  'open', false),
  ('won',          'Успешно реализовано',                'green',  1000, 'won',  true),
  ('lost',         'Закрыто и не реализовано',           'red',    1100, 'lost', true)
) as s(code, name, color_key, sort, kind, is_system);

-- ── причины отказа как в amoCRM ──
update public.lost_reasons set archived_at = now()
where name in ('Дорого', 'Купили у конкурентов', 'Не устроили сроки', 'Передумали') and archived_at is null;
insert into public.lost_reasons (name, sort) values
  ('Слишком дорого', 10), ('Пропала потребность', 20), ('Не устроили условия', 30), ('Выбрали других', 40), ('Уже купили', 50)
on conflict (name) do update set archived_at = null, sort = excluded.sort;
update public.lost_reasons set sort = 60 where name = 'Не выходит на связь';
