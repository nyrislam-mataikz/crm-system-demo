"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { Icon } from "@/components/shell/icons";
import { cn } from "@/lib/cn";

// Колокольчик напоминаний. Один опрос на вкладку (раз в 30 с, только видимая вкладка),
// сколько бы колокольчиков ни было на странице (боковое меню и шапка телефона).

let count = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

async function refresh(): Promise<void> {
  try {
    const res = await fetch("/api/me/unread", { cache: "no-store" });
    if (res.ok) {
      const body = (await res.json()) as { unread?: unknown };
      const next = typeof body.unread === "number" ? body.unread : 0;
      if (next !== count) {
        count = next;
        listeners.forEach((l) => l());
      }
    }
  } catch {
    // сеть пропала — попробуем в следующий раз
  }
}

function loop() {
  timer = setTimeout(async () => {
    if (document.visibilityState === "visible") await refresh();
    if (listeners.size) loop();
  }, 30_000);
}

function onVisible() {
  if (document.visibilityState === "visible") void refresh();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refresh();
    loop();
    document.addEventListener("visibilitychange", onVisible);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    }
  };
}

/** Обновить колокольчик сразу (после «прочитано»). */
export function refreshNotificationBell(): void {
  void refresh();
}

export function NotificationBell({ className }: { className?: string }) {
  const n = useSyncExternalStore(
    subscribe,
    () => count,
    () => 0,
  );
  const label = n > 0 ? `Напоминания: ${n} новых` : "Напоминания";
  return (
    <Link
      href="/notifications"
      className={cn("relative inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken hover:text-ink", className)}
      aria-label={label}
      title={label}
    >
      <Icon name="bell" className="size-[18px]" />
      {n > 0 ? (
        <span className="absolute -right-0.5 -top-0.5 inline-flex min-w-[18px] items-center justify-center rounded-pill bg-danger px-1 text-[10px] font-bold leading-[18px] text-white">
          {n > 99 ? "99+" : n}
        </span>
      ) : null}
    </Link>
  );
}
