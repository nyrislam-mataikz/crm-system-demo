-- Права и RLS таблиц CRM. authenticated — только SELECT. Менеджеры видят и ведут ВСЕ сделки (решение заказчика).
-- Замерщик к сделкам/контактам/платежам доступа не имеет: всё нужное для выезда лежит в самом замере.

alter table public.pipelines enable row level security;
alter table public.pipeline_stages enable row level security;
alter table public.lost_reasons enable row level security;
alter table public.contacts enable row level security;
alter table public.deals enable row level security;
alter table public.deal_stage_history enable row level security;
alter table public.deal_events enable row level security;
alter table public.notes enable row level security;
alter table public.tasks enable row level security;
alter table public.deal_payments enable row level security;
alter table public.measurements enable row level security;

-- ── Чтение ──
grant select on public.pipelines, public.pipeline_stages, public.lost_reasons,
  public.contacts, public.deals, public.deal_stage_history, public.deal_events,
  public.notes, public.tasks, public.deal_payments, public.measurements to authenticated;
grant select on public.deal_financials, public.deal_board_items to authenticated;

create policy pipelines_select on public.pipelines for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));
create policy pipeline_stages_select on public.pipeline_stages for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));
create policy lost_reasons_select on public.lost_reasons for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));

create policy contacts_select on public.contacts for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));
create policy deals_select on public.deals for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));
create policy deal_stage_history_select on public.deal_stage_history for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));
create policy deal_events_select on public.deal_events for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));
create policy notes_select on public.notes for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));
create policy deal_payments_select on public.deal_payments for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));

-- Задачи: руководитель и менеджеры — все; остальные — назначенные им.
create policy tasks_select on public.tasks for select to authenticated
  using (
    (select app.effective_role()) in ('admin', 'manager')
    or (assignee_id = (select auth.uid()) and (select app.effective_role()) is not null)
  );

-- Замеры: руководитель и менеджеры — все; замерщик — свои назначенные (не «ожидающие»).
create policy measurements_select on public.measurements for select to authenticated
  using (
    (select app.effective_role()) in ('admin', 'manager')
    or ((select app.effective_role()) = 'measurer' and measurer_id = (select auth.uid()) and status <> 'pending')
  );

-- ── Запись — только сервер (service_role), и только нужные операции ──
-- Сначала снимаем выданное Supabase по умолчанию (ALL, включая DELETE/TRUNCATE).
revoke all on public.pipelines, public.pipeline_stages, public.lost_reasons, public.contacts, public.deals,
  public.deal_stage_history, public.deal_events, public.notes, public.tasks, public.deal_payments, public.measurements,
  public.deal_financials, public.deal_board_items from service_role;
revoke all on sequence public.deal_number_seq from service_role;

grant select, insert, update on public.pipelines, public.pipeline_stages, public.lost_reasons to service_role;
grant select, insert, update on public.contacts, public.deals, public.notes, public.tasks, public.measurements to service_role;
grant select, insert on public.deal_stage_history, public.deal_events to service_role;
grant select, insert on public.deal_payments to service_role;
revoke update, delete, truncate on public.deal_payments, public.deal_stage_history, public.deal_events from service_role;
grant select on public.deal_financials, public.deal_board_items to service_role;
grant usage, select on sequence public.deal_number_seq to service_role;
