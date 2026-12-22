import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { formatDateRu, toBizParts } from "@/lib/domain/dates";
import { requireRole } from "@/lib/server/auth";
import { AUDIT_TABLES, listAudit } from "@/lib/server/dal/audit";
import { profileNames } from "@/lib/server/dal/deals";

export const metadata: Metadata = { title: "Журнал действий" };

const TABLE_LABEL: Record<string, string> = {
  deals: "Сделки",
  deal_payments: "Платежи",
  contacts: "Клиенты",
  measurements: "Замеры",
  profiles: "Сотрудники",
  settings: "Настройки",
  pipeline_stages: "Этапы",
  tasks: "Задачи",
  notes: "Заметки",
  deal_files: "Файлы сделок",
  deal_extra_orders: "Доп. заказы",
  deal_door_wishes: "Пожелания по дверям",
  ai_settings: "ИИ: настройки",
  ai_knowledge: "ИИ: база знаний",
  events: "Входы и события",
};

const ACTION_LABEL: Record<string, string> = {
  insert: "создание",
  update: "изменение",
  delete: "удаление",
  "auth.login_succeeded": "вход",
  "auth.login_failed": "неудачный вход",
  "auth.logout": "выход",
  "auth.rate_limited": "блокировка подбора пароля",
  "auth.mfa_enrolled": "подключён код подтверждения",
  "auth.mfa_verified": "вход подтверждён кодом",
  "auth.mfa_failed": "неверный код подтверждения",
  "auth.password_changed": "смена пароля",
  "user.created": "создан сотрудник",
  "user.role_changed": "смена роли",
  "user.team_changed": "смена отдела",
  "user.reverse_payments_changed": "право сторнировать оплаты",
  "user.pipeline_access_changed": "доступ к воронке (Цех / Продажи)",
  "chat.ai_toggled": "ИИ в чате включён/выключен",
  "site.webhook_url_revealed": "показан адрес для заявок с сайта",
  "telephony.webhook_url_revealed": "показаны адреса для кабинета Sipuni",
  "telephony.sip_line_saved": "SIP-номер звонилки добавлен или заменён",
  "telephony.sip_line_removed": "SIP-номер звонилки удалён",
  "user.deactivated": "сотрудник отключён",
  "user.reactivated": "сотрудник включён",
  "user.password_reset": "сброс пароля",
};

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("admin");
  const sp = await searchParams;
  const table = typeof sp.table === "string" ? sp.table : undefined;
  const page = Math.max(0, Number.parseInt(typeof sp.page === "string" ? sp.page : "0", 10) || 0);
  const [{ items, hasMore }, names] = await Promise.all([listAudit(user, { table, page }), profileNames()]);
  const href = (p: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    const m = { table, page: undefined as string | undefined, ...p };
    if (m.table) q.set("table", m.table);
    if (m.page && m.page !== "0") q.set("page", m.page);
    const s = q.toString();
    return s ? `/admin/audit?${s}` : "/admin/audit";
  };

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-5">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Управление</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Журнал действий</h1>
        <p className="mt-1 text-sm text-muted">Кто, что и когда изменил. Записи журнала нельзя изменить или удалить.</p>
      </div>
      <div className="mb-4 flex flex-wrap gap-1">
        <Link href={href({ table: undefined })} className={cn("rounded-pill px-3.5 py-1.5 text-sm font-medium", !table ? "bg-inverse text-ink-inverse" : "text-muted hover:bg-sunken")}>
          Всё
        </Link>
        {[...AUDIT_TABLES, "events"].map((t) => (
          <Link key={t} href={href({ table: t })} className={cn("rounded-pill px-3.5 py-1.5 text-sm font-medium", table === t ? "bg-inverse text-ink-inverse" : "text-muted hover:bg-sunken")}>
            {TABLE_LABEL[t] ?? t}
          </Link>
        ))}
      </div>
      <Card>
        {items.length === 0 ? (
          <EmptyState title="Записей нет" />
        ) : (
          <ul className="divide-y divide-rule">
            {items.map((e) => {
              const { date, time } = toBizParts(new Date(e.at));
              const who = e.actorId ? (names.get(e.actorId) ?? "Сотрудник") : e.actorKind === "system" ? "Система" : e.actorKind;
              return (
                <li key={e.id} className="px-5 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="w-32 shrink-0 text-subtle">
                      {formatDateRu(date)} {time}
                    </span>
                    <span className="font-semibold">{who}</span>
                    <span>{ACTION_LABEL[e.action] ?? e.action}</span>
                    {e.table ? <Badge>{TABLE_LABEL[e.table] ?? e.table}</Badge> : null}
                    {e.changedFields?.length ? <span className="text-muted">{e.changedFields.join(", ")}</span> : null}
                  </div>
                  {e.oldData || e.newData ? (
                    <details className="mt-1.5">
                      <summary className="cursor-pointer text-xs text-accent">Подробнее</summary>
                      <pre className="mt-2 max-h-72 overflow-auto rounded-sm bg-sunken p-3 text-xs">
                        {JSON.stringify(
                          e.changedFields?.length
                            ? Object.fromEntries(e.changedFields.map((f) => [f, { было: e.oldData?.[f] ?? null, стало: e.newData?.[f] ?? null }]))
                            : (e.newData ?? e.oldData),
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <div className="mt-4 flex justify-between">
        {page > 0 ? (
          <Link className={buttonClass("secondary", "sm")} href={href({ page: String(page - 1) })}>
            ← Новее
          </Link>
        ) : (
          <span />
        )}
        {hasMore ? (
          <Link className={buttonClass("secondary", "sm")} href={href({ page: String(page + 1) })}>
            Старее →
          </Link>
        ) : null}
      </div>
    </div>
  );
}
