<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Правила проекта DEMO CRM

Стек: Next.js 16.4 (App Router, `proxy.ts`), React 19.2, Tailwind v4, Supabase (Postgres + Auth + Storage), zod.
Node 24 (`.nvmrc`). Если в шелле сломан Homebrew-node — `export PATH="$HOME/.nvm/versions/node/v24.14.1/bin:$PATH"`.

## Безопасность (обязательно)
- **Браузер не ходит в Supabase.** Никаких `@supabase/*` вне `lib/server/**` и `scripts/**` (ESLint это запрещает).
  Ни одной `NEXT_PUBLIC_*` переменной. Cookie сессии — HttpOnly.
- **Чтение** — Server Components через `lib/server/dal/*` (user-клиент, работает RLS). Возвращаем DTO с явными полями.
- **Запись** — только Server Actions, обёрнутые в `defineAction` (`lib/server/action.ts`):
  роль → zod (`z.strictObject`) → лимит → `assert*Access` (объект виден через RLS, иначе 404) → `can*()` → сервис →
  admin-клиент с `actor` → guarded UPDATE (`.eq('version', v)`) или RPC `svc_*`.
- Каждая **страница** сама вызывает `requireUser`/`requireRole` (layout не защищает Server Actions и прямые запросы).
- Маршруты `app/api/**`: GET без побочных эффектов; POST — только вебхуки (подпись) и крон (Bearer, `safeEqual`).
- Инварианты (переходы, неизменяемость, защита этапов) — в Postgres (CHECK + триггеры), не только в TS.
- Ошибки пользователю — общий русский текст + код запроса; детали только в серверный лог (без телефонов и токенов).

## Данные
- Деньги — `numeric(14,2)` + валюта, в TS — строки/целые тиыны (`lib/domain/money.ts`), никогда float.
- Платежи только добавляются (сторно — отдельная строка). Сделки и контакты не удаляются — архив.
- Бизнес-даты — по Алматы (`lib/domain/dates.ts`, в SQL `app.biz_today()`), в Postgres только `'Asia/Almaty'`, не `'+05'`.
- Миграции — `supabase/migrations/`, новые файлы с отметкой времени; старые не правим.

## Процесс
- После каждой завершённой задачи — запись в корневой `WORKLOG.md` (по-русски, просто) и коммит.
- В git добавляем только явные пути; папка `crm/` в корне — чужой шаблон, её не трогаем и не коммитим.
