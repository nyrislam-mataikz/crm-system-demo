-- Права и RLS звонков. authenticated — только SELECT; журнал звонков видят руководитель и менеджеры
-- (замерщику звонки не нужны). События АТС и заказы звонков — только сервер.

alter table public.calls enable row level security;
alter table public.call_events enable row level security;
alter table public.call_requests enable row level security;

-- Снимаем выданное Supabase по умолчанию (ALL, включая DELETE/TRUNCATE).
revoke all on public.calls, public.call_events, public.call_requests from service_role, anon, authenticated;

-- ── Чтение ──
grant select on public.calls to authenticated;

create policy calls_select on public.calls for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));

-- call_events, call_requests — без политик: только сервер.

-- ── Запись — только сервер ──
grant select, insert, update on public.calls, public.call_requests to service_role;
grant select, insert on public.call_events to service_role;

-- ── Записи разговоров: приватное хранилище, без политик на storage.objects ──
-- Слушают только по подписанной ссылке на 2 минуты, которую выдаёт сервер после проверки прав.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('call-recordings', 'call-recordings', false, 41943040, array['audio/mpeg', 'audio/wav', 'audio/ogg'])
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
