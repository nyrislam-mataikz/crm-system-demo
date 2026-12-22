"use client";

import { useSyncExternalStore } from "react";
import { cn } from "@/lib/cn";
import { leadAge, leadAtTitle } from "@/lib/domain/lead-time";

// Одни часы на все карточки доски: раз в 30 секунд пересчитываем «N минут назад» (без своего таймера у каждой карточки).
const subscribers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(cb: () => void) {
  subscribers.add(cb);
  timer ??= setInterval(() => subscribers.forEach((f) => f()), 30_000);
  return () => {
    subscribers.delete(cb);
    if (!subscribers.size && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}
const minuteNow = () => Math.floor(Date.now() / 60_000);

/** «Поступила 6 минут назад» на карточке сделки; полная дата — в подсказке. */
export function LeadTime({ at, className }: { at: string; className?: string }) {
  const minute = useSyncExternalStore(subscribe, minuteNow, minuteNow);
  return (
    <span className={cn("whitespace-nowrap", className)} title={leadAtTitle(at)} suppressHydrationWarning>
      🕑 {leadAge(at, new Date(minute * 60_000 + 59_999))}
    </span>
  );
}
