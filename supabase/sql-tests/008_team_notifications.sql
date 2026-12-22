-- Уведомления менеджеров и цеха: сделка в цех, смена этапа цехом, примечания, @упоминания.
-- Сотрудники из 001: a1 (руководитель), b1 (менеджер), c1 (замерщик); здесь же — сотрудник цеха w1.

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000e1', 'workshop@test.kz');
insert into public.profiles (id, full_name, email, role, active, team)
values ('00000000-0000-0000-0000-0000000000e1', 'Анатолий Цех', 'workshop@test.kz', 'manager', true, 'workshop');

set role service_role;
do $$
declare
  r record;
  v_deal uuid;
  v_ws_new uuid := (select s.id from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.code = 'workshop' and s.code = 'w_new');
  v_ws_cut uuid := (select s.id from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.code = 'workshop' and s.code = 'w_cutting');
  v_ws uuid := (select id from public.pipelines where code = 'workshop');
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  select * into r from public.svc_create_deal('00000000-0000-0000-0000-0000000000b1', null, 'Клиент цеха', '+77017778899',
    'Двери в цех', 400000, 'Алматы', 'ул. 1', '00000000-0000-0000-0000-0000000000b1', 'manual', 'new');
  v_deal := r.deal_id;

  -- менеджер b1 переводит сделку в цех → цеху
  perform set_config('app.actor_id', '00000000-0000-0000-0000-0000000000b1', true);
  update public.deals set pipeline_id = v_ws, stage_id = v_ws_new where id = v_deal;
  assert exists (select 1 from public.notifications where kind = 'workshop_new' and deal_id = v_deal and user_id = '00000000-0000-0000-0000-0000000000e1'),
    'цеху: новый заказ';
  assert not exists (select 1 from public.notifications where kind = 'workshop_new' and user_id = '00000000-0000-0000-0000-0000000000b1'),
    'себе не шлём';

  -- цех сменил этап → ответственному b1
  perform set_config('app.actor_id', '00000000-0000-0000-0000-0000000000e1', true);
  update public.deals set stage_id = v_ws_cut where id = v_deal;
  assert exists (select 1 from public.notifications where kind = 'workshop_stage' and deal_id = v_deal and user_id = '00000000-0000-0000-0000-0000000000b1'),
    'менеджеру: цех сменил этап';

  -- цех пишет примечание → ответственному
  insert into public.notes (deal_id, kind, body, author_id) values (v_deal, 'note', 'Покраска будет в пятницу', '00000000-0000-0000-0000-0000000000e1');
  assert exists (select 1 from public.notifications where kind = 'deal_note' and deal_id = v_deal and user_id = '00000000-0000-0000-0000-0000000000b1'),
    'менеджеру: примечание цеха';

  -- менеджер пишет по заказу в цехе → цеху; @упоминание руководителя
  insert into public.notes (deal_id, kind, body, author_id)
  values (v_deal, 'note', '@Анатолий Цех клиент просит матовый, @' || (select full_name from public.profiles where id = '00000000-0000-0000-0000-0000000000a1') || ' в курсе', '00000000-0000-0000-0000-0000000000b1');
  assert exists (select 1 from public.notifications where kind = 'mention' and user_id = '00000000-0000-0000-0000-0000000000e1'), 'упоминание цеха';
  assert exists (select 1 from public.notifications where kind = 'mention' and user_id = '00000000-0000-0000-0000-0000000000a1'), 'упоминание руководителя';
  assert (select count(*) from public.notifications where user_id = '00000000-0000-0000-0000-0000000000e1' and kind in ('mention', 'deal_note')) = 1,
    'упомянутому — одно уведомление, без дубля «примечание»';
end $$;
reset role;

select 'team notifications: ok' as result;
