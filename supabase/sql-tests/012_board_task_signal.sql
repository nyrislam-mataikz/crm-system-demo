-- Метка задач на карточке доски: ближайший срок открытой задачи и сколько их. Закрытые и отменённые не считаются.
-- Используются данные 001–011: b1 (менеджер).

create temp table bt (k text primary key, v uuid);
grant all on bt to authenticated;

do $$
declare
  v_deal uuid := (select id from public.deals where archived_at is null and status = 'open' order by created_at desc limit 1);
begin
  insert into bt values ('deal', v_deal);
  update public.tasks set status = 'cancelled', completed_at = now() where deal_id = v_deal and status = 'open';
  assert (select open_tasks = 0 and next_task_at is null from public.deal_board_items where id = v_deal), 'без задач — 0 и пусто';

  insert into public.tasks (deal_id, assignee_id, title, due_at, created_by) values
    (v_deal, '00000000-0000-0000-0000-0000000000b1', 'Позже', now() + interval '3 days', '00000000-0000-0000-0000-0000000000b1'),
    (v_deal, '00000000-0000-0000-0000-0000000000b1', 'Ближайшая', now() + interval '2 hours', '00000000-0000-0000-0000-0000000000b1');
  insert into public.tasks (deal_id, assignee_id, title, due_at, created_by, status, completed_at, completed_by) values
    (v_deal, '00000000-0000-0000-0000-0000000000b1', 'Уже сделана', now() - interval '1 day', '00000000-0000-0000-0000-0000000000b1', 'done', now(), '00000000-0000-0000-0000-0000000000b1');
end $$;

-- менеджер видит то же через представление (права — как у таблиц)
set role authenticated;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated","aal":"aal1"}', false); end $$;
do $$
declare
  r record;
begin
  select open_tasks, next_task_at into r from public.deal_board_items where id = (select v from bt where k = 'deal');
  assert r.open_tasks = 2, 'открытых задач 2, а не ' || r.open_tasks;
  assert r.next_task_at between now() + interval '1 hour' and now() + interval '3 hours', 'ближайшая — через 2 часа';
end $$;
reset role;

select 'board task signal: ok' as result;
