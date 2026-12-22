import type { Metadata } from "next";
import { NotificationList } from "@/components/notifications/notification-list";
import { Card, EmptyState } from "@/components/ui/card";
import { bizToday, formatDayMonth, toBizParts } from "@/lib/domain/dates";
import { requireUser } from "@/lib/server/auth";
import { listNotifications } from "@/lib/server/dal/notifications";

export const metadata: Metadata = { title: "Напоминания" };

export default async function NotificationsPage() {
  const user = await requireUser();
  const items = await listNotifications(user);
  const today = bizToday();
  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-5">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Колокольчик</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Напоминания</h1>
      </div>
      {items.length ? (
        <NotificationList
          items={items.map((n) => {
            const { date, time } = toBizParts(new Date(n.createdAt));
            return { id: n.id, title: n.title, body: n.body, link: n.link, read: n.read, when: date === today ? time : `${formatDayMonth(date)} ${time}` };
          })}
        />
      ) : (
        <Card>
          <EmptyState title="Напоминаний пока нет" text="Здесь появятся напоминания о замерах, сроках и задачах." />
        </Card>
      )}
    </div>
  );
}
