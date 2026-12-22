-- Право сторнировать оплату — не только руководителю: галочка у сотрудника в «Команде».
-- Менеджеры иногда вносят оплату ошибочно, а руководитель не успевает исправлять сам.
-- Проверка — в коде сервера (lib/domain/policy.ts, reverse_payment); смена галочки пишется в журнал действий.

alter table public.profiles add column can_reverse_payments boolean not null default false;

-- сотрудник читает своё право (как роль и активность) — по нему CRM показывает кнопку «Сторно»
grant select (can_reverse_payments) on public.profiles to authenticated;
