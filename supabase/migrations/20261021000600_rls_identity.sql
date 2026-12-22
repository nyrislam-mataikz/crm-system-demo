-- Права и RLS для таблиц доступа. Принцип: authenticated — только SELECT по политикам;
-- запись — только service_role (сервер после проверки прав в коде) и только нужные операции.

alter table public.profiles enable row level security;
alter table public.settings enable row level security;
alter table public.telegram_link_tokens enable row level security;
alter table public.audit_log enable row level security;
alter table app.rate_limits enable row level security;

-- Supabase по умолчанию даёт service_role ВСЁ (включая DELETE и TRUNCATE, который обходит построчные триггеры).
-- Снимаем и выдаём только нужные операции.
revoke all on public.profiles, public.settings, public.telegram_link_tokens, public.audit_log from service_role;

-- ── profiles ──
-- Браузеру/пользователю видны только безопасные колонки.
grant select (id, full_name, role, active, must_change_password) on public.profiles to authenticated;
grant select, insert, update on public.profiles to service_role;

create policy profiles_select on public.profiles
  for select to authenticated
  using (
    id = (select auth.uid())
    or (select app.effective_role()) in ('admin', 'manager')
  );

-- ── settings ──
grant select on public.settings to authenticated;
grant select, update on public.settings to service_role;

create policy settings_select on public.settings
  for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));

-- ── telegram_link_tokens: только сервер ──
grant select, insert, update, delete on public.telegram_link_tokens to service_role;

-- ── audit_log: читает только руководитель (с MFA); пишут триггеры и svc_audit_event ──
grant select on public.audit_log to authenticated;
grant select, insert on public.audit_log to service_role;
revoke update, delete, truncate on public.audit_log from service_role;

create policy audit_log_select on public.audit_log
  for select to authenticated
  using ((select app.effective_role()) = 'admin');

-- ── rate_limits: только сервер ──
grant select, insert, update, delete on app.rate_limits to service_role;
