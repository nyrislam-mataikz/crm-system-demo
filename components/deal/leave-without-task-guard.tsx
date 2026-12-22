"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";

/** Якорь блока задач и поле «Новая задача» — куда ведёт кнопка «Поставить задачу». */
export const TASKS_ANCHOR = "deal-tasks";
export const TASK_TITLE_INPUT = "tp-title";

export function focusNewTask(): void {
  document.getElementById(TASKS_ANCHOR)?.scrollIntoView({ behavior: "smooth", block: "start" });
  // фокус — после прокрутки, иначе браузер прыгнет к полю без плавности
  window.setTimeout(() => document.getElementById(TASK_TITLE_INPUT)?.focus({ preventScroll: true }), 350);
}

/**
 * Переход не уводит из сделки: та же сделка и её страницы (КП и т. п.) или скачивание файла (/api/…: файл,
 * запись звонка — страница остаётся на месте).
 */
export function staysInDeal(url: URL, origin: string, dealPath: string): boolean {
  if (url.origin !== origin) return false;
  return url.pathname === dealPath || url.pathname.startsWith(`${dealPath}/`) || url.pathname.startsWith("/api/");
}

// Navigation API (Chrome, Edge, Яндекс Браузер, новые Safari и Firefox): только то, что нужно здесь.
type NavigateEventLike = Event & { navigationType: string; cancelable: boolean; destination: { url: string; key: string } };
type NavigationLike = EventTarget & { traverseTo(key: string): { finished: Promise<unknown> } };

/**
 * Предупреждение при выходе из открытой сделки без задачи: «Задача не поставлена — точно выйти?».
 * Ловит переходы по ссылкам (меню, «← Сделки», карточка клиента) и кнопку «Назад» браузера.
 * «Назад» ловится через Navigation API — до того, как роутер Next увидит переход (popstate приходит уже после
 * смены адреса, и роутер Next получает его первым). В браузере без Navigation API «Назад» не ловится.
 * Закрытие вкладки не ловим: браузер показал бы своё «Изменения могут не сохраниться» — это сбивало бы с толку.
 */
export function LeaveWithoutTaskGuard({ active }: { active: boolean }) {
  const router = useRouter();
  const [leave, setLeave] = useState<(() => void) | null>(null);

  useEffect(() => {
    if (!active) return;
    const dealPath = window.location.pathname;
    let allowed = false;

    function onClick(e: MouseEvent) {
      if (allowed || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement)) return;
      if ((link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const url = new URL(link.href, window.location.href);
      // звонок, почта, WhatsApp-ссылки, якоря и страницы этой же сделки, скачивание файла — не уход из сделки
      if (url.protocol !== "http:" && url.protocol !== "https:") return;
      if (staysInDeal(url, window.location.origin, dealPath)) return;
      e.preventDefault();
      e.stopPropagation();
      setLeave(() => () => {
        allowed = true;
        if (url.origin === window.location.origin) router.push(`${url.pathname}${url.search}${url.hash}`);
        else window.location.assign(url.href);
      });
    }

    const navigation = (window as unknown as { navigation?: NavigationLike }).navigation;
    function onNavigate(event: Event) {
      const e = event as NavigateEventLike;
      // браузер даёт отменить «Назад» не всегда (например, без нажатий на странице) — тогда не мешаем
      if (allowed || e.navigationType !== "traverse" || !e.cancelable) return;
      if (staysInDeal(new URL(e.destination.url), window.location.origin, dealPath)) return;
      e.preventDefault();
      const key = e.destination.key;
      setLeave(() => () => {
        allowed = true;
        navigation?.traverseTo(key).finished.catch(() => window.history.back());
      });
    }

    document.addEventListener("click", onClick, true);
    navigation?.addEventListener("navigate", onNavigate);
    return () => {
      document.removeEventListener("click", onClick, true);
      navigation?.removeEventListener("navigate", onNavigate);
    };
  }, [active, router]);

  return (
    <Dialog open={leave !== null} onClose={() => setLeave(null)} title="Задача не поставлена">
      <p className="mb-5 text-sm text-muted">
        На эту сделку нет ни одной задачи. Без следующего шага клиента легко потерять. Поставьте задачу — например, «перезвонить завтра в 10:00».
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          className="flex-1"
          onClick={() => {
            setLeave(null);
            focusNewTask();
          }}
        >
          Поставить задачу
        </Button>
        <Button
          variant="secondary"
          className="flex-1"
          onClick={() => {
            const go = leave;
            setLeave(null);
            go?.();
          }}
        >
          Всё равно выйти
        </Button>
      </div>
    </Dialog>
  );
}
