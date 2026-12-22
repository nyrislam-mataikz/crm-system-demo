"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { setMyShiftAction } from "@/app/(crm)/shift-actions";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { shortTime } from "@/lib/domain/shift";

export type MyShiftProps = { onShift: boolean; since: string | null; late: boolean; ended: boolean };

function useShift() {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  function set(on: boolean) {
    if (!on && !window.confirm("Закончить смену? Новые заявки перестанут приходить к вам, пока снова не начнёте смену.")) return;
    startTransition(async () => {
      const r = await setMyShiftAction({ on });
      if (!r.ok) {
        toast.show(r.message, "error");
        return;
      }
      toast.show(r.data.onShift ? "Смена начата — новые заявки будут приходить вам по кругу" : "Смена закончена", "success");
      router.refresh();
    });
  }
  return { pending, set };
}

const sinceLabel = (s: MyShiftProps) => `На смене с ${shortTime(s.since ?? "")}${s.late ? " · опоздание" : ""}`;

/**
 * Смена в боковом меню и шапке телефона: на смене — зелёная точка «На смене с 9:02», иначе — кнопка «Начать смену».
 * Новые заявки по кругу получают только те, кто на смене; опоздавший — меньшую долю.
 */
export function ShiftToggle({ shift, variant }: { shift: MyShiftProps; variant: "sidebar" | "collapsed" | "header" }) {
  const { pending, set } = useShift();

  if (variant === "collapsed") {
    const label = shift.onShift ? `${sinceLabel(shift)} — нажмите, чтобы закончить` : "Начать смену";
    return (
      <button
        type="button"
        disabled={pending}
        onClick={() => set(!shift.onShift)}
        aria-label={label}
        title={label}
        className="inline-flex size-9 items-center justify-center rounded-pill hover:bg-sunken disabled:opacity-60"
      >
        <span className={cn("size-3 rounded-pill", shift.onShift ? "bg-success" : "border-2 border-task-ring")} aria-hidden="true" />
      </button>
    );
  }

  if (!shift.onShift) {
    return (
      <Button size="sm" loading={pending} onClick={() => set(true)} className={variant === "sidebar" ? "w-full" : undefined}>
        {shift.ended ? "Снова на смену" : "Начать смену"}
      </Button>
    );
  }

  return (
    <div className={cn("flex items-center gap-2 text-sm", variant === "sidebar" ? "justify-between rounded-sm px-2 py-1" : "")}>
      <span
        className={cn("inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap font-medium", shift.late ? "text-warning" : "text-success")}
        title={shift.late ? "Смена начата после начала рабочего дня — сегодня вам приходит меньше новых заявок" : undefined}
      >
        <span className={cn("size-2 shrink-0 rounded-pill", shift.late ? "bg-warning" : "bg-success")} aria-hidden="true" />
        <span className="truncate">{variant === "sidebar" ? sinceLabel(shift) : "На смене"}</span>
      </span>
      {variant === "sidebar" ? (
        <button type="button" disabled={pending} onClick={() => set(false)} className="shrink-0 text-xs text-muted hover:text-ink disabled:opacity-60">
          Закончить
        </button>
      ) : null}
    </div>
  );
}

/**
 * Напоминание в рабочее время: менеджер из круга не на смене — заявки к нему не приходят.
 * workStart — начало дня, lateShare — доля заявок опоздавшему (%), graceEnd — до скольких ночная очередь ждёт опоздавших.
 */
export function ShiftBanner({ workStart, lateShare, graceEnd }: { workStart: string; lateShare: number; graceEnd: string }) {
  const { pending, set } = useShift();
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning-soft px-4 py-3 text-sm print:hidden">
      <span>
        <span className="font-semibold text-warning">Вы не на смене.</span> Новые заявки к вам не приходят — их получают коллеги на смене. Смена
        начинается в {shortTime(workStart)}: кто начал позже, получает в этот день {lateShare}% заявок, а ночные заявки после {shortTime(graceEnd)}{" "}
        делятся только между теми, кто на смене.
      </span>
      <Button size="sm" loading={pending} onClick={() => set(true)}>
        Начать смену
      </Button>
    </div>
  );
}
