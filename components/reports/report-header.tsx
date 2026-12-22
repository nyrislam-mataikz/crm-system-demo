import type { ReactNode } from "react";
import { PeriodFilter } from "@/components/reports/period-filter";
import type { ReportContext } from "@/lib/server/report-context";

/** Заголовок отчёта и фильтры в одну строку над содержимым. */
export function ReportHeader({ title, ctx, isAdmin, children }: { title: string; ctx: ReportContext; isAdmin: boolean; children?: ReactNode }) {
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Аналитика · {ctx.scopeLabel}</div>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">{title}</h1>
        </div>
        {children}
      </div>
      <PeriodFilter
        period={{ key: ctx.period.key, fromDate: ctx.period.fromDate, toDate: ctx.period.toDate, label: ctx.period.label }}
        scope={ctx.scope}
        staff={ctx.staff}
        canChooseScope={isAdmin}
      />
    </>
  );
}
