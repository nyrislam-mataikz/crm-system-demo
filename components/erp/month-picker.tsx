"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/cn";
import { monthLabel, shiftMonth, type MonthKey } from "@/lib/domain/erp";

const btn = "inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken hover:text-ink disabled:opacity-40";

/** Выбор месяца стрелками: ?m=2026-11 в адресе страницы. Дальше чем на год вперёд не листается. */
export function MonthPicker({ month, max }: { month: MonthKey; max: MonthKey }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const go = (m: MonthKey) => {
    const next = new URLSearchParams(params.toString());
    next.set("m", m);
    startTransition(() => router.push(`${pathname}?${next.toString()}`, { scroll: false }));
  };
  return (
    <div className="flex items-center gap-1 rounded-pill border border-rule bg-raised p-1" role="group" aria-label="Месяц">
      <button type="button" className={btn} onClick={() => go(shiftMonth(month, -1))} aria-label="Предыдущий месяц">
        ‹
      </button>
      <span className={cn("min-w-32 text-center text-sm font-semibold tabular-nums")}>{monthLabel(month)}</span>
      <button type="button" className={btn} onClick={() => go(shiftMonth(month, 1))} disabled={month >= max} aria-label="Следующий месяц">
        ›
      </button>
      {pending ? <Spinner className="ml-1 size-4 text-muted" /> : null}
    </div>
  );
}
