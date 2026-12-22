-- Журнал действий: только добавление. Кто, что, когда, над чем, старое/новое значение.

create table public.audit_log (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  actor_id uuid,
  actor_kind public.actor_kind not null,
  action text not null check (char_length(action) between 1 and 80),
  table_name text check (char_length(table_name) <= 80),
  record_id text check (char_length(record_id) <= 80),
  old_data jsonb,
  new_data jsonb,
  changed_fields text[],
  ip inet,
  user_agent text check (char_length(user_agent) <= 300),
  request_id text check (char_length(request_id) <= 64),
  meta jsonb not null default '{}' check (jsonb_typeof(meta) = 'object')
);

create index audit_log_record_idx on public.audit_log (table_name, record_id, occurred_at desc);
create index audit_log_actor_idx on public.audit_log (actor_id, occurred_at desc);
create index audit_log_time_idx on public.audit_log (occurred_at desc);

create trigger audit_log_append_only before update or delete on public.audit_log
  for each row execute function app.tg_append_only();
create trigger audit_log_no_truncate before truncate on public.audit_log
  for each statement execute function app.tg_append_only();

-- Построчный аудит изменений. В режиме импорта пропускается (импорт пишет одно сводное событие).
create or replace function app.tg_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_changed text[];
  v_id text;
begin
  if app.is_import() then
    return coalesce(new, old);
  end if;

  if tg_op = 'INSERT' then
    v_new := to_jsonb(new);
    v_id := v_new ->> 'id';
  elsif tg_op = 'UPDATE' then
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
    v_id := v_new ->> 'id';
    select array_agg(k order by k) into v_changed
    from jsonb_object_keys(v_new) as k
    where v_new -> k is distinct from v_old -> k
      and k not in ('updated_at', 'version');
    if v_changed is null then
      return new; -- по сути ничего не изменилось
    end if;
  else
    v_old := to_jsonb(old);
    v_id := v_old ->> 'id';
  end if;

  insert into public.audit_log (actor_id, actor_kind, action, table_name, record_id, old_data, new_data, changed_fields, request_id)
  values (app.actor_id(), app.actor_kind(), lower(tg_op), tg_table_name, v_id, v_old, v_new, v_changed, app.request_id());

  return coalesce(new, old);
end
$$;

create trigger profiles_audit after insert or update on public.profiles
  for each row execute function app.tg_audit();
create trigger settings_audit after update on public.settings
  for each row execute function app.tg_audit();

-- Явные события приложения (входы, MFA, смена ролей, выгрузки…).
create or replace function public.svc_audit_event(
  p_action text,
  p_actor_id uuid,
  p_actor_kind public.actor_kind,
  p_table text,
  p_record_id text,
  p_meta jsonb,
  p_ip text,
  p_user_agent text,
  p_request_id text
) returns void
language plpgsql set search_path = '' as $$
begin
  insert into public.audit_log (actor_id, actor_kind, action, table_name, record_id, meta, ip, user_agent, request_id)
  values (
    p_actor_id,
    p_actor_kind,
    p_action,
    p_table,
    p_record_id,
    coalesce(p_meta, '{}'::jsonb),
    case when p_ip ~ '^[0-9a-fA-F:.]{3,45}$' then p_ip::inet end,
    left(p_user_agent, 300),
    left(p_request_id, 64)
  );
end
$$;

revoke all on function public.svc_audit_event(text, uuid, public.actor_kind, text, text, jsonb, text, text, text) from public, anon, authenticated;
grant execute on function public.svc_audit_event(text, uuid, public.actor_kind, text, text, jsonb, text, text, text) to service_role;
