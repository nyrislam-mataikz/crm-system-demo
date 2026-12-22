"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/cn";
import { PERIOD_KEYS, PERIOD_LABEL, type PeriodKey } from "@/lib/domain/periods";

const pill = (active: boolean) =>
  cn(
    "shrink-0 rounded-pill px-3.5 py-1.5 text-sm font-medium transition-colors",
    active ? "bg-ink text-ink-inverse" : "text-muted hover:bg-sunken hover:text-ink",
  );

/**
 * Фильтры отчётов в одну строку над содержимым: период (как в amoCRM: Сегодня, Вчера, Неделя, Месяц, Период) и чьи цифры.
 * Менеджер видит только свои («Мои»); руководитель — «Все», «Мои» или конкретного сотрудника. Всё — в адресе страницы.
 */
export function PeriodFilter({
  period,
  scope,
  staff,
  canChooseScope,
}: {
  period: { key: PeriodKey; fromDate: string; toDate: string; label: string };
  scope: { mode: "mine" | "all" | "employee"; ownerId: string | null };
  staff: { id: string; name: string }[];
  canChooseScope: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [customOpen, setCustomOpen] = useState(period.key === "custom");
  const [from, setFrom] = useState(period.fromDate);
  const [to, setTo] = useState(period.toDate);

  const go = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    startTransition(() => router.push(`${pathname}?${next.toString()}`, { scroll: false }));
  };

  return (
    <div className="mb-5 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="-mx-1 flex max-w-full gap-0.5 overflow-x-auto rounded-pill border border-rule bg-raised p-1" role="group" aria-label="Период">
          {PERIOD_KEYS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={period.key === k}
              className={pill(period.key === k)}
              onClick={() => {
                if (k === "custom") setCustomOpen(true);
                else {
                  setCustomOpen(false);
                  go({ p: k, from: null, to: null });
                }
              }}
            >
              {PERIOD_LABEL[k]}
            </button>
          ))}
        </div>

        {canChooseScope ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex gap-0.5 rounded-pill border border-rule bg-raised p-1" role="group" aria-label="Чьи цифры">
              <button type="button" aria-pressed={scope.mode === "all"} className={pill(scope.mode === "all")} onClick={() => go({ scope: null, employee: null })}>
                Все
              </button>
              <button type="button" aria-pressed={scope.mode === "mine"} className={pill(scope.mode === "mine")} onClick={() => go({ scope: "mine", employee: null })}>
                Мои
              </button>
            </div>
            {staff.length > 1 ? (
              <Select
                inline
                aria-label="Сотрудник"
                value={scope.mode === "employee" ? (scope.ownerId ?? "") : ""}
                onChange={(e) => go({ scope: null, employee: e.target.value || null })}
                className="py-1.5 text-sm"
              >
                <option value="">Все сотрудники</option>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>
        ) : (
          <span className="rounded-pill border border-rule bg-raised px-3.5 py-1.5 text-sm font-medium text-muted" title="Менеджер видит свои показатели">
            Мои
          </span>
        )}
        {pending ? <Spinner className="size-4 text-muted" /> : null}
      </div>

      {customOpen ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (from && to) go({ p: "custom", from, to });
          }}
        >
          <label className="text-sm">
            <span className="mb-1 block text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">С</span>
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="rounded-pill border border-rule bg-canvas px-3 py-1.5 text-sm" required />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">По</span>
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="rounded-pill border border-rule bg-canvas px-3 py-1.5 text-sm" required />
          </label>
          <Button type="submit" size="sm">
            Показать
          </Button>
        </form>
      ) : null}
      <p className="text-sm text-muted">{period.label}</p>
    </div>
  );
}
