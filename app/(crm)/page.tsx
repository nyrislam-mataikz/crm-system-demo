import type { Metadata } from "next";
import Link from "next/link";
import { displayName, waitingLabel } from "@/components/inbox/format";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { badgeOf } from "@/components/measurements/view";
import { bizToday, dueLabel, toBizParts } from "@/lib/domain/dates";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { requireRole } from "@/lib/server/auth";
import { listAwaitingThreads } from "@/lib/server/dal/chats";
import { listTasks, todayBounds } from "@/lib/server/dal/deals";
import { countMeasurements, listMeasurements } from "@/lib/server/dal/measurements";

export const metadata: Metadata = { title: "Главная" };

export default async function HomePage() {
  const user = await requireRole("admin", "manager");
  const firstName = user.fullName.split(" ")[0] ?? user.fullName;
  const [awaiting, pending, counts, tasks] = await Promise.all([
    listAwaitingThreads(user, 6),
    listMeasurements(user, "pending"),
    countMeasurements(user),
    listTasks(user, "mine"),
  ]);
  const today = bizToday();
  const { end } = todayBounds();
  const now = new Date().toISOString();
  // мои задачи: просроченные и на сегодня
  const dueTasks = tasks.filter((t) => t.dueAt < end);

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-6">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Требует внимания</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display sm:text-3xl">Здравствуйте, {firstName}</h1>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card>
          <CardHeader
            eyebrow="Замеры"
            title="Ждут назначения"
            actions={
              <Link href="/measurements" className="text-sm font-semibold text-accent hover:underline">
                Все{counts.pending > pending.slice(0, 6).length ? ` (${counts.pending})` : ""}
              </Link>
            }
          />
          {pending.length ? (
            <ul className="divide-y divide-rule">
              {pending.slice(0, 6).map((m) => {
                const badge = badgeOf(m);
                return (
                  <li key={m.id}>
                    <Link href={m.dealNumber ? `/deals/${m.dealNumber}` : "/measurements"} className="block px-5 py-3 hover:bg-sunken">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold">{m.header.customerName ?? m.contactName ?? "Без имени"}</span>
                        {badge ? <Badge tone={badge.tone}>{badge.label}</Badge> : null}
                      </div>
                      <div className="mt-0.5 truncate text-sm text-muted">
                        {m.dealNumber ? `${formatDealNumber(m.dealNumber)} · ` : ""}
                        {m.dueOn ? dueLabel(m.dueOn, today) : "без срока"}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState title="Все замеры назначены" text="Здесь появятся оплаченные заказы, которым ещё не назначен замерщик, — с отсчётом срока." />
          )}
        </Card>
        <Card>
          <CardHeader eyebrow="Чаты" title="Ждут ответа" actions={<Link href="/inbox" className="text-sm font-semibold text-accent hover:underline">Все чаты</Link>} />
          {awaiting.length ? (
            <ul className="divide-y divide-rule">
              {awaiting.map((t) => (
                <li key={t.id}>
                  <Link href={`/inbox?t=${t.id}`} className="block px-5 py-3 hover:bg-sunken">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold">{displayName(t)}</span>
                      <Badge tone="warning">{waitingLabel(t.awaitingReplySince!)}</Badge>
                    </div>
                    <div className="mt-0.5 truncate text-sm text-muted">
                      {t.dealNumber ? `${formatDealNumber(t.dealNumber)} · ` : ""}
                      {t.lastMessagePreview ?? ""}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="Все клиенты получили ответ" text="Здесь появятся сообщения клиентов из мессенджеров, на которые ещё не ответили." />
          )}
        </Card>
        <Card>
          <CardHeader eyebrow="Задачи" title="На сегодня" actions={<Link href="/tasks" className="text-sm font-semibold text-accent hover:underline">Все задачи</Link>} />
          {dueTasks.length ? (
            <ul className="divide-y divide-rule">
              {dueTasks.slice(0, 6).map((t) => {
                const overdue = t.dueAt < now;
                return (
                  <li key={t.id}>
                    <Link href={t.dealNumber ? `/deals/${t.dealNumber}` : "/tasks"} className="block px-5 py-3 hover:bg-sunken">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold">{t.title}</span>
                        <Badge tone={overdue ? "danger" : "accent"}>{overdue ? "Просрочена" : toBizParts(new Date(t.dueAt)).time}</Badge>
                      </div>
                      <div className="mt-0.5 truncate text-sm text-muted">
                        {t.dealNumber ? `${formatDealNumber(t.dealNumber)} · ` : ""}
                        {t.contactName ?? ""}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState title="На сегодня задач нет" text="Здесь появятся ваши задачи на сегодня и просроченные." />
          )}
        </Card>
      </div>
    </div>
  );
}
