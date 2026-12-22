"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/cn";
import { PERIOD_KEYS, PERIOD_LABEL, type PeriodKey } from "@/lib/domain/periods";

const pill = (active: boolean) =>
  cn("shrink-0 whitespace-nowrap rounded-pill px-3 py-1 text-sm font-medium transition-colors", active ? "bg-inverse text-ink-inverse" : "text-muted hover:bg-sunken hover:text-ink");

/**
 * Отбор сделок для руководителя: когда поступила заявка (всё время, сегодня, вчера, неделя, месяц, свой период)
 * и чьи сделки (конкретный ответственный). Всё — в адресе страницы, поэтому работает и на доске, и в списке.
 */
export function AdminDealFilter({
  period,
  employeeId,
  staff,
}: {
  period: { key: PeriodKey; fromDate: string; toDate: string } | null;
  employeeId: string | null;
  staff: { id: string; name: string }[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [customOpen, setCustomOpen] = useState(period?.key === "custom");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Almaty" }).format(new Date());
  const [from, setFrom] = useState(period?.fromDate ?? today);
  const [to, setTo] = useState(period?.toDate ?? today);

  const go = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    // список — с первой страницы
    next.delete("page");
    const s = next.toString();
    startTransition(() => router.push(s ? `${pathname}?${s}` : pathname, { scroll: false }));
  };

  return (
    <div className="mb-4 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Поступили</span>
        <div className="-mx-1 flex max-w-full gap-0.5 overflow-x-auto rounded-pill border border-rule bg-raised p-1 [scrollbar-width:none]" role="group" aria-label="Когда поступила заявка">
          <button type="button" aria-pressed={!period} className={pill(!period)} onClick={() => (setCustomOpen(false), go({ p: null, from: null, to: null }))}>
            Всё время
          </button>
          {PERIOD_KEYS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={period?.key === k}
              className={pill(period?.key === k)}
              onClick={() => {
                if (k === "custom") {
                  setCustomOpen(true);
                  return;
                }
                setCustomOpen(false);
                go({ p: k, from: null, to: null });
              }}
            >
              {PERIOD_LABEL[k]}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Ответственный</span>
          <Select
            aria-label="Ответственный"
            value={employeeId ?? ""}
            onChange={(e) => go({ emp: e.target.value || null, owner: null })}
            className="w-auto min-w-44 py-1.5"
          >
            <option value="">Все</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </label>
        {pending ? <Spinner className="size-4 text-muted" /> : null}
      </div>
      {customOpen ? (
        <form
          className="flex flex-wrap items-center gap-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (from && to && from <= to) go({ p: "custom", from, to });
          }}
        >
          <span className="text-muted">с</span>
          <input type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} className="rounded-sm border border-rule bg-raised px-2.5 py-1.5" aria-label="С какого дня" />
          <span className="text-muted">по</span>
          <input type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} className="rounded-sm border border-rule bg-raised px-2.5 py-1.5" aria-label="По какой день" />
          <Button type="submit" size="sm" variant="secondary" disabled={!from || !to || from > to}>
            Показать
          </Button>
        </form>
      ) : null}
    </div>
  );
}
