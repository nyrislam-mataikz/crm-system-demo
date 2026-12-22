import type { Metadata } from "next";
import { StageDot } from "@/components/deals/bits";
import { ReportHeader } from "@/components/reports/report-header";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import type { ColorKey } from "@/lib/domain/stages";
import { count, money, moneyShort, pct } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { funnelReport, type FunnelReport } from "@/lib/server/dal/reports";
import { reportContext, type SearchParams } from "@/lib/server/report-context";

export const metadata: Metadata = { title: "Анализ продаж" };

type Stage = FunnelReport["stages"][number];

/** Среднее время в этапе: «≈ 3 дн.», «≈ 5 ч», «меньше часа». */
function timeInStage(days: number): string {
  const hours = days * 24;
  if (hours < 1) return "в этапе меньше часа";
  if (hours < 24) return `≈ ${Math.round(hours)} ч в этапе`;
  return `≈ ${(Math.round(days * 10) / 10).toString().replace(".", ",")} дн. в этапе`;
}

function StageColumn({ s }: { s: Stage }) {
  return (
    <div className="flex min-w-0 flex-col rounded-lg border border-rule">
      <div className="flex items-center gap-2 border-b border-rule px-3 py-2.5 text-sm font-semibold">
        <StageDot colorKey={s.color as ColorKey} />
        <span className="truncate" title={s.name}>
          {s.name}
        </span>
      </div>
      <dl className="flex flex-1 flex-col gap-3 p-3 text-sm">
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Сейчас</dt>
          <dd className="font-display text-xl font-semibold tabular-nums">{count(s.now)}</dd>
          <dd className="text-xs text-muted">{money(s.now_sum)}</dd>
        </div>
        <div className="rounded-md bg-accent-soft px-2.5 py-2">
          <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-accent">Перешли в этап</dt>
          <dd className="font-display text-xl font-semibold tabular-nums">{count(s.entered)}</dd>
          <dd className="text-xs text-muted">{money(s.entered_sum)}</dd>
        </div>
        <div className="mt-auto">
          <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Потеряны</dt>
          <dd className={cn("tabular-nums", s.lost > 0 ? "font-semibold text-danger" : "text-muted")}>
            {count(s.lost)}
            {s.lost_sum ? ` · ${moneyShort(s.lost_sum)}` : ""}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/** Анализ продаж (как в amoCRM): сделки по этапам и конверсия сделок периода. */
export default async function SalesAnalysisPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin", "manager");
  const ctx = await reportContext(user, searchParams);
  const f = await funnelReport(user, ctx.period, ctx.scope);
  const flow = f.stages.filter((s) => s.kind !== "lost");
  const lostTotal = f.stages.reduce((n, s) => n + s.lost, 0);

  return (
    <>
      <ReportHeader title="Анализ продаж" ctx={ctx} isAdmin={user.role === "admin"} />

      <Card>
        <CardHeader
          eyebrow="Воронка"
          title="Сделки по этапам"
          actions={
            <span className="text-sm text-muted">
              Новых за период: <span className="font-semibold text-ink">{count(f.cohort)}</span> · отказов: <span className="font-semibold text-ink">{count(lostTotal)}</span>
            </span>
          }
        />
        <div className="overflow-x-auto p-4">
          <div className="grid auto-cols-[minmax(168px,1fr)] grid-flow-col gap-3">
            {flow.map((s) => (
              <StageColumn key={s.id} s={s} />
            ))}
          </div>
        </div>
        <p className="border-t border-rule px-5 py-3 text-xs text-subtle">
          «Сейчас» — открытые сделки в этапе; «Перешли в этап» — попали в этап за период; «Потеряны» — переведены в «Отказ» с этого этапа за период.
        </p>
      </Card>

      <Card className="mt-4">
        <CardHeader eyebrow="Конверсия" title="Сколько сделок периода дошли до этапа" />
        <div className="p-5">
          {f.cohort === 0 ? (
            <EmptyState title="Новых сделок за период нет" text="Выберите период подлиннее — например, «Месяц»." />
          ) : (
            <ul className="space-y-3" aria-label="Конверсия по этапам">
              {flow.map((s) => {
                const reached = s.reached ?? 0;
                return (
                  <li key={s.id} className="grid grid-cols-[minmax(0,180px)_minmax(0,1fr)_auto] items-center gap-3 text-sm max-sm:grid-cols-[minmax(0,1fr)_auto]" title={`${s.name}: ${reached} из ${f.cohort}`}>
                    <span className="flex min-w-0 items-center gap-2">
                      <StageDot colorKey={s.color as ColorKey} />
                      <span className="truncate">{s.name}</span>
                    </span>
                    <div className="h-2.5 rounded-r-[4px] bg-accent max-sm:order-last max-sm:col-span-2" style={{ width: `${(reached / f.cohort) * 100}%`, minWidth: reached ? 4 : 0 }} aria-hidden="true" />
                    <span className="whitespace-nowrap text-right tabular-nums">
                      <span className="font-semibold">{pct(reached, f.cohort)}</span>
                      <span className="text-muted"> · {count(reached)}</span>
                      {s.avg_days !== null ? <span className="block text-xs text-subtle">{timeInStage(s.avg_days)}</span> : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Card>
    </>
  );
}
