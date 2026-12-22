"use client";

import { useEffect, useEffectEvent } from "react";

// Опрос сервера вместо живых подписок (для них браузеру нужен ключ базы — у нас его нет).
// Во скрытой вкладке не опрашиваем; при возврате на вкладку — сразу. При ошибках пауза растёт до 32×.

export function usePoll(fn: () => Promise<void>, intervalMs: number, enabled = true): void {
  const tick = useEffectEvent(fn);

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;

    const schedule = () => {
      if (!stopped) timer = setTimeout(run, intervalMs * 2 ** failures);
    };
    const run = async () => {
      // запрос уже идёт — он сам назначит следующий; иначе получились бы два параллельных цикла
      if (stopped || inFlight) return;
      if (document.visibilityState === "hidden") return schedule();
      inFlight = true;
      try {
        await tick();
        failures = 0;
      } catch {
        failures = Math.min(failures + 1, 5);
      } finally {
        inFlight = false;
      }
      schedule();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && !inFlight) {
        clearTimeout(timer);
        void run();
      }
    };

    document.addEventListener("visibilitychange", onVisible);
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [intervalMs, enabled]);
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** GET JSON с нашего сервера. Сессия истекла — на вход. */
export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store", headers: { Accept: "application/json" } });
  if (res.status === 401) {
    // сессия истекла: полная перезагрузка на вход сбрасывает состояние страницы
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/login");
    throw new HttpError(401, "unauthenticated");
  }
  if (!res.ok) {
    let message = "Не удалось загрузить данные.";
    try {
      const body = (await res.json()) as { message?: unknown };
      if (typeof body.message === "string") message = body.message;
    } catch {
      // не JSON — оставляем общий текст
    }
    throw new HttpError(res.status, message);
  }
  return (await res.json()) as T;
}
