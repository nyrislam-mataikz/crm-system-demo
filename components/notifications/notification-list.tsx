"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { markNotificationsReadAction } from "@/app/notifications/actions";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { refreshNotificationBell } from "./bell";

export type NotificationItem = { id: number; title: string; body: string | null; link: string | null; when: string; read: boolean };

export function NotificationList({ items }: { items: NotificationItem[] }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const unread = items.filter((i) => !i.read).length;

  const mark = (ids: number[] | null, then?: string) =>
    startTransition(async () => {
      const r = await markNotificationsReadAction({ ids });
      if (!r.ok) {
        toast.show(r.message, "error");
        return;
      }
      refreshNotificationBell();
      if (then) router.push(then);
      else router.refresh();
    });

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="text-sm text-muted">{unread ? `Новых: ${unread}` : "Новых нет"}</p>
        {unread ? (
          <Button size="sm" variant="secondary" onClick={() => mark(null)} loading={pending}>
            Прочитать всё
          </Button>
        ) : null}
      </div>
      <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule bg-raised">
        {items.map((n) => (
          <li key={n.id}>
            <button
              type="button"
              onClick={() => (n.read ? n.link && router.push(n.link) : mark([n.id], n.link ?? undefined))}
              className={cn("flex w-full items-start gap-3 px-5 py-3.5 text-left hover:bg-sunken", !n.read && "bg-accent-soft/40")}
            >
              <span aria-hidden="true" className={cn("mt-1.5 size-2 shrink-0 rounded-pill", n.read ? "bg-transparent" : "bg-accent")} />
              <span className="min-w-0 flex-1">
                <span className={cn("block", n.read ? "text-ink" : "font-semibold")}>{n.title}</span>
                {n.body ? <span className="mt-0.5 block text-sm text-muted">{n.body}</span> : null}
              </span>
              <span className="shrink-0 text-xs text-subtle tabular-nums">{n.when}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
