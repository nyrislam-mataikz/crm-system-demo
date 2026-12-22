-- Права и RLS переписки. authenticated — только SELECT; переписку видят руководитель и менеджеры
-- (замерщику чаты не нужны: всё для выезда — в замере). Запись — только сервер, только нужные операции.

alter table public.chat_channels enable row level security;
alter table public.contact_handles enable row level security;
alter table public.chat_threads enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_status_events enable row level security;
alter table public.chat_thread_reads enable row level security;
alter table public.chat_webhook_failures enable row level security;

-- Снимаем выданное Supabase по умолчанию (ALL, включая DELETE/TRUNCATE).
revoke all on public.chat_channels, public.contact_handles, public.chat_threads, public.chat_messages, public.chat_status_events,
  public.chat_thread_reads, public.chat_webhook_failures, public.chat_thread_list from service_role, anon, authenticated;

-- ── Чтение ──
grant select on public.chat_channels, public.contact_handles, public.chat_threads, public.chat_messages, public.chat_thread_reads to authenticated;
grant select on public.chat_thread_list to authenticated;

create policy chat_channels_select on public.chat_channels for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));
create policy contact_handles_select on public.contact_handles for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));
create policy chat_threads_select on public.chat_threads for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));
create policy chat_messages_select on public.chat_messages for select to authenticated
  using ((select app.effective_role()) in ('admin', 'manager'));
create policy chat_thread_reads_select on public.chat_thread_reads for select to authenticated
  using (user_id = (select auth.uid()) and (select app.effective_role()) in ('admin', 'manager'));

-- chat_status_events, chat_webhook_failures — без политик: только сервер.

-- ── Запись — только сервер ──
grant select, insert, update on public.chat_channels, public.chat_threads, public.chat_messages, public.chat_webhook_failures,
  public.chat_thread_reads, public.contact_handles to service_role;
grant select, insert on public.chat_status_events to service_role;
grant select on public.chat_thread_list to service_role;
revoke update, delete, truncate on public.chat_status_events from service_role;

-- ── Хранилище файлов переписки: приватное, без политик на storage.objects ──
-- Файлы читаются только по подписанной ссылке на 2 минуты, которую выдаёт сервер после проверки прав.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chat-media', 'chat-media', false, 26214400,
  array[
    'image/jpeg', 'image/png', 'image/webp', 'image/gif',
    'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr',
    'video/mp4', 'video/3gpp',
    'application/pdf', 'text/plain', 'text/vcard',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/octet-stream'
  ]
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
