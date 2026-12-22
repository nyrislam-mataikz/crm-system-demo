"use client";

import { useSyncExternalStore } from "react";

// Число чатов без ответа в меню (клиент написал, ему ещё не ответили и отметку не сняли) — а не непрочитанных:
// открыть чат мало, чтобы он перестал считаться. Один опрос на вкладку, сколько бы значков ни было на странице
// (боковое меню и нижняя панель): общее хранилище на уровне модуля.

let count = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

async function refresh(): Promise<void> {
  try {
    const res = await fetch("/api/chats/unread", { cache: "no-store" });
    if (res.ok) {
      const body = (await res.json()) as { awaiting?: unknown };
      const next = typeof body.awaiting === "number" ? body.awaiting : 0;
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

/** Обновить значок сразу (например, после открытия чата). */
export function refreshChatUnread(): void {
  void refresh();
}

export function ChatUnreadBadge({ className }: { className?: string }) {
  const n = useSyncExternalStore(
    subscribe,
    () => count,
    () => 0,
  );
  if (n <= 0) return null;
  return (
    <span
      className={`inline-flex min-w-5 items-center justify-center rounded-pill bg-accent px-1.5 text-[11px] font-bold leading-5 text-accent-fg ${className ?? ""}`}
      aria-label={`Чатов без ответа: ${n}`}
      title="Чатов без ответа"
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}
