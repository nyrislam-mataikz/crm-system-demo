"use client";

import { useSyncExternalStore } from "react";
import { cn } from "@/lib/cn";

// Непрочитанные сообщения внутреннего чата — значок в меню и в шапке на телефоне. Один опрос на вкладку
// (раз в 30 с), сколько бы значков ни было; экран чата сам сообщает свежее число (setTeamUnread).

let count = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

function emit(next: number) {
  if (next !== count) {
    count = next;
    listeners.forEach((l) => l());
  }
}

async function refresh(): Promise<void> {
  try {
    const res = await fetch("/api/team/unread", { cache: "no-store" });
    if (res.ok) {
      const body = (await res.json()) as { unread?: unknown };
      emit(typeof body.unread === "number" ? body.unread : 0);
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

/** Экран чата уже знает число (список чатов) — значок обновляется сразу, без лишнего запроса. */
export function setTeamUnread(n: number): void {
  emit(Math.max(0, n));
}

export function TeamUnreadBadge({ className }: { className?: string }) {
  const n = useSyncExternalStore(
    subscribe,
    () => count,
    () => 0,
  );
  if (n <= 0) return null;
  return (
    <span
      className={cn("inline-flex min-w-5 items-center justify-center rounded-pill bg-accent px-1.5 text-[11px] font-bold leading-5 text-accent-fg", className)}
      aria-label={`Непрочитанных сообщений: ${n}`}
      title="Непрочитанные сообщения коллег"
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}
