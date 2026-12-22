-- Доступ к воронкам целиком (решение 19.11): в «Команде» у каждого сотрудника две галочки —
--  «Видит все карточки Цеха» и «Видит все карточки Продаж». Без галочек менеджер видит как раньше: свои, без ответственного
--  и общие (пока идёт раздача). Руководитель (с MFA) видит всё всегда — галочки ему не нужны.
--  • Смотреть чужую карточку ≠ вести её: изменять чужую сделку менеджер продаж по-прежнему не может (политика в приложении).
--  • Всё, что принадлежит сделке (клиент, заметки, задачи, оплаты, файлы, замеры, переписка, звонки), открывается тем же
--    правилом: подзапросы к deals в их правилах идут с RLS сделок.
--  • Отдел «Цех» раньше видел всё по признаку отдела. Теперь — по галочкам: нынешним сотрудникам цеха они включены, и
--    при переводе в «Цех» включаются сами; руководитель может потом снять лишнюю.

alter table public.profiles
  add column sees_workshop_deals boolean not null default false,
  add column sees_sales_deals boolean not null default false;
comment on column public.profiles.sees_workshop_deals is 'Видит все сделки воронки «Цех» (галочка в «Команде»).';
comment on column public.profiles.sees_sales_deals is 'Видит все сделки воронки «Продажи» (галочка в «Команде»).';

-- нынешний цех видел всё — так и остаётся
update public.profiles set sees_workshop_deals = true, sees_sales_deals = true where team = 'workshop';

-- перевод в отдел «Цех» (или новый сотрудник цеха) — сразу обе галочки, как было раньше у отдела
create or replace function app.tg_profiles_workshop_access() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.team = 'workshop' and (tg_op = 'INSERT' or old.team is distinct from 'workshop') then
    new.sees_workshop_deals := true;
    new.sees_sales_deals := true;
  end if;
  return new;
end
$$;
create trigger profiles_workshop_access before insert or update of team on public.profiles
  for each row execute function app.tg_profiles_workshop_access();

-- Видит все сделки: руководитель с MFA; менеджер — если у него обе галочки.
create or replace function app.sees_all_deals() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case
             when p.role = 'admin' then coalesce((select auth.jwt()) ->> 'aal', 'aal1') = 'aal2'
             when p.role = 'manager' then p.sees_workshop_deals and p.sees_sales_deals
             else false
           end
    from public.profiles p
    where p.id = (select auth.uid()) and p.active
  ), false)
$$;

-- Воронки, которые менеджер видит целиком (по галочкам).
create or replace function app.open_pipelines() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select pl.id
  from public.profiles p
  join public.pipelines pl
    on (pl.code = 'workshop' and p.sees_workshop_deals) or (pl.code = 'sales' and p.sees_sales_deals)
  where p.id = (select auth.uid()) and p.active and p.role = 'manager'
$$;
revoke all on function app.open_pipelines() from public;
grant execute on function app.open_pipelines() to authenticated, service_role;

drop policy deals_select on public.deals;
create policy deals_select on public.deals for select to authenticated
  using (
    (select app.sees_all_deals())
    or (
      (select app.effective_role()) = 'manager'
      and (
        owner_id = (select auth.uid())
        or (status = 'open' and archived_at is null and (owner_id is null or (shared and (select app.shared_pool_open()))))
        or pipeline_id in (select app.open_pipelines())
      )
    )
  );
