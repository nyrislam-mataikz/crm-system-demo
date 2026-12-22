-- ИИ «только новым клиентам»: руководитель включает режим, и ИИ отвечает только тем, кто пишет впервые — раньше
-- переписки с этим клиентом не было ни в одном чате (звонки не считаются). Как только сотрудник сам напишет в такой чат
-- (из CRM или с телефона), чат перестаёт быть «новым» и ИИ в нём больше не отвечает — насовсем, без паузы.

alter table public.ai_settings add column new_clients_only boolean not null default false;
comment on column public.ai_settings.new_clients_only is
  'true — ИИ отвечает только в чатах с ai_new_client (клиент написал впервые и сотрудник в чат ещё не писал)';

alter table public.chat_threads add column ai_new_client boolean not null default false;
comment on column public.chat_threads.ai_new_client is
  'Клиент написал впервые (раньше переписки не было) и сотрудник в этот чат ещё не писал. Ставится и снимается триггером сообщений';

-- Отметка ставится по первому сообщению клиента. Старое сообщение (догрузка истории WhatsApp после переподключения)
-- клиента новым не делает. Сообщение сотрудника отметку снимает; вернуть её нельзя — у клиента уже есть переписка.
create or replace function app.tg_chat_messages_ai_new_client() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.direction = 'out' and new.origin in ('crm', 'app_echo') then
    update public.chat_threads set ai_new_client = false where id = new.thread_id and ai_new_client;
  elsif new.direction = 'in' and new.origin = 'customer' and new.duplicate_of is null
        and new.msg_timestamp > now() - interval '1 hour'
        and not exists (
          select 1 from public.chat_messages m
          where (m.contact_id = new.contact_id or m.thread_id = new.thread_id)
            and m.id <> new.id
            and m.origin <> 'system'
            -- пропущенный звонок в WhatsApp — не переписка
            and m.type not in ('system', 'missing_call')
        ) then
    update public.chat_threads set ai_new_client = true where id = new.thread_id and not ai_new_client;
  end if;
  return null;
end
$$;

create trigger chat_messages_ai_new_client after insert on public.chat_messages
  for each row execute function app.tg_chat_messages_ai_new_client();

-- ── Очередь ответов: в режиме «только новым» — только чаты новых клиентов ──
-- (копия из 20261109000100_ignored_phones.sql с одной добавленной проверкой)
create or replace function public.svc_ai_enqueue(p_thread_ids uuid[], p_delay_sec int) returns int
language plpgsql set search_path = '' as $$
declare
  v_s record;
  v_delay int;
begin
  select s.enabled, s.reply_delay_sec, s.new_clients_only into v_s from public.ai_settings s where s.id;
  if not coalesce(v_s.enabled, false) then
    return 0;
  end if;
  v_delay := greatest(1, least(coalesce(p_delay_sec, v_s.reply_delay_sec, 15), 300));
  insert into app.ai_reply_jobs as j (thread_id, due_at)
  select distinct t, now() + make_interval(secs => v_delay)
  from unnest(p_thread_ids) as t
  where exists (
    select 1 from public.chat_threads c join public.contacts k on k.id = c.contact_id
    where c.id = t and not k.is_internal
      and (not v_s.new_clients_only or c.ai_new_client)
  )
  -- взятую в работу задачу не разблокируем: её закончит тот, кто взял, и увидит, что срок сдвинулся
  on conflict (thread_id) do update set due_at = excluded.due_at, attempts = 0;
  return v_delay;
end
$$;
revoke all on function public.svc_ai_enqueue(uuid[], int) from public, anon, authenticated;
grant execute on function public.svc_ai_enqueue(uuid[], int) to service_role;
