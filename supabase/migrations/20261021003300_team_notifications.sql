-- Общение менеджеров и цеха через сделку: уведомления в колокольчик.
--  • сделка попала в воронку «Цех» → сотрудникам цеха;
--  • цех сменил этап → ответственному менеджеру;
--  • примечание в сделке → ответственному (если пишет не он), а по сделкам цеха — и цеху;
--  • @Имя Фамилия в примечании → упомянутому.
-- Импорт из amoCRM уведомлений не создаёт.

alter table public.profiles add column team text not null default 'sales' check (team in ('sales', 'workshop'));
update public.profiles set team = 'workshop' where email = 'tseh@demo-crm.example';

create or replace function app.notify(p_user uuid, p_kind text, p_deal uuid, p_title text, p_body text, p_link text, p_key text)
returns void language sql set search_path = '' as $$
  insert into public.notifications (user_id, kind, deal_id, title, body, link, dedupe_key)
  select p_user, p_kind, p_deal, left(p_title, 200), left(p_body, 1000), p_link, left(p_key, 200)
  where exists (select 1 from public.profiles p where p.id = p_user and p.active)
  on conflict (dedupe_key) do nothing
$$;

-- ── этап сделки: попала в цех / цех сменил этап ──
create or replace function app.tg_deals_team_notify() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_ws uuid := (select id from public.pipelines where code = 'workshop');
  v_actor uuid := app.actor_id();
  v_stage text;
  r record;
begin
  if app.is_import() or v_ws is null or new.stage_id is not distinct from old.stage_id then
    return null;
  end if;
  select name into v_stage from public.pipeline_stages where id = new.stage_id;

  if new.pipeline_id = v_ws and old.pipeline_id is distinct from v_ws then
    for r in select p.id from public.profiles p where p.team = 'workshop' and p.active and p.id is distinct from v_actor loop
      perform app.notify(r.id, 'workshop_new', new.id, format('Новый заказ в цех: сделка №%s', new.number),
        coalesce(nullif(new.title, ''), v_stage), format('/deals/%s', new.number),
        format('wsn:%s:%s:%s', new.id, r.id, extract(epoch from now())::bigint));
    end loop;
  elsif new.pipeline_id = v_ws and new.owner_id is not null and new.owner_id is distinct from v_actor then
    perform app.notify(new.owner_id, 'workshop_stage', new.id, format('Цех: сделка №%s — «%s»', new.number, v_stage),
      nullif(new.title, ''), format('/deals/%s', new.number),
      format('wss:%s:%s:%s', new.id, new.stage_id, extract(epoch from now())::bigint));
  end if;
  return null;
end
$$;

create trigger deals_team_notify after update of stage_id, pipeline_id on public.deals
  for each row execute function app.tg_deals_team_notify();

-- ── примечания и @упоминания ──
create or replace function app.tg_notes_notify() returns trigger
language plpgsql set search_path = '' as $$
declare
  d record;
  v_author text;
  v_author_team text;
  v_preview text;
  r record;
  v_told uuid[] := '{}';
begin
  if app.is_import() or new.kind <> 'note' or new.deal_id is null or new.author_id is null then
    return null;
  end if;
  select dd.id, dd.number, dd.owner_id, (pp.code = 'workshop') as in_workshop into d
  from public.deals dd join public.pipelines pp on pp.id = dd.pipeline_id where dd.id = new.deal_id;
  select full_name, team into v_author, v_author_team from public.profiles where id = new.author_id;
  v_preview := left(regexp_replace(new.body, '\s+', ' ', 'g'), 300);

  -- @упоминания: «@» + полное имя сотрудника (как его вставляет подсказка в форме)
  for r in
    select p.id from public.profiles p
    where p.active and p.id <> new.author_id
      -- имя целиком: «@Замерщик» не срабатывает на «@Замерщик 2»
      and new.body ~ ('(^|[^[:alnum:]])@' || regexp_replace(p.full_name, '([.^$*+?()\[\]{}|\\])', '\\\1', 'g') || '($|[^[:alnum:]])')
      -- если упомянут «Замерщик 2», то «Замерщик» — не упомянут
      and not exists (
        select 1 from public.profiles q
        where q.active and q.id <> p.id and q.full_name like p.full_name || ' %' and position('@' || q.full_name in new.body) > 0
      )
  loop
    perform app.notify(r.id, 'mention', d.id, format('%s упомянул(а) вас: сделка №%s', v_author, d.number), v_preview,
      format('/deals/%s', d.number), format('mn:%s:%s', new.id, r.id));
    v_told := v_told || r.id;
  end loop;

  -- ответственному, если пишет не он
  if d.owner_id is not null and d.owner_id <> new.author_id and not d.owner_id = any (v_told) then
    perform app.notify(d.owner_id, 'deal_note', d.id, format('%s: примечание в сделке №%s', v_author, d.number), v_preview,
      format('/deals/%s', d.number), format('nt:%s:%s', new.id, d.owner_id));
    v_told := v_told || d.owner_id;
  end if;

  -- по сделке в цехе пишет не цех → цеху
  if d.in_workshop and v_author_team <> 'workshop' then
    for r in select p.id from public.profiles p where p.team = 'workshop' and p.active and p.id <> new.author_id and not p.id = any (v_told) loop
      perform app.notify(r.id, 'deal_note', d.id, format('%s: примечание к заказу №%s', v_author, d.number), v_preview,
        format('/deals/%s', d.number), format('nt:%s:%s', new.id, r.id));
    end loop;
  end if;
  return null;
end
$$;

create trigger notes_notify after insert on public.notes
  for each row execute function app.tg_notes_notify();

revoke all on function app.notify(uuid, text, uuid, text, text, text, text) from public;
