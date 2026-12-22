-- WhatsApp для менеджеров на отдельном адресе wa.demo-crm.example (решение заказчика 18.11): переписка на весь экран, то же
-- подключение WhatsApp (новое «связанное устройство» не нужно), вход по логину CRM. Там ВСЕ сотрудники (руководитель
-- и менеджеры) видят все чаты номера компании и могут в них писать — как с общего телефона. В самой CRM правила прежние:
-- менеджер видит переписку своих сделок.
-- Список чатов для этого режима: то же, что chat_thread_list, но «прочитано» — конкретного сотрудника (p_user), а не
-- текущего входа. Вызывает только сервер (service_role) после проверки роли; замерщику и отключённому — пусто.

create or replace function public.svc_wa_thread_list(p_user uuid)
returns table (
  id uuid,
  channel_id uuid,
  channel_label text,
  channel_transport text,
  chat_type text,
  chat_id text,
  contact_id uuid,
  contact_name text,
  contact_phone text,
  messenger_name text,
  contact_username text,
  deal_id uuid,
  deal_number bigint,
  deal_stage_id uuid,
  deal_status public.deal_status,
  deal_owner_id uuid,
  deal_owner_name text,
  last_inbound_at timestamptz,
  last_outbound_at timestamptz,
  last_message_at timestamptz,
  last_message_preview text,
  last_message_direction text,
  awaiting_reply_since timestamptz,
  last_read_at timestamptz,
  unread boolean
)
language sql stable set search_path = '' as $$
  select
    t.id,
    t.channel_id,
    ch.label,
    ch.transport,
    t.chat_type,
    t.chat_id,
    t.contact_id,
    c.full_name,
    c.phone_e164,
    c.messenger_name,
    h.username,
    t.deal_id,
    d.number,
    d.stage_id,
    d.status,
    d.owner_id,
    o.full_name,
    t.last_inbound_at,
    t.last_outbound_at,
    t.last_message_at,
    t.last_message_preview,
    t.last_message_direction,
    t.awaiting_reply_since,
    r.last_read_at,
    (t.last_inbound_received_at is not null and (r.last_read_at is null or r.last_read_at < t.last_inbound_received_at))
  from public.chat_threads t
  join public.chat_channels ch on ch.id = t.channel_id
  join public.contacts c on c.id = t.contact_id
  left join public.contact_handles h on h.chat_type = t.chat_type and h.chat_id = t.chat_id
  left join public.deals d on d.id = t.deal_id
  left join public.profiles o on o.id = d.owner_id
  left join public.chat_thread_reads r on r.thread_id = t.id and r.user_id = p_user
  where exists (select 1 from public.profiles p where p.id = p_user and p.active and p.role in ('admin', 'manager'))
$$;
revoke all on function public.svc_wa_thread_list(uuid) from public, anon, authenticated;
grant execute on function public.svc_wa_thread_list(uuid) to service_role;
