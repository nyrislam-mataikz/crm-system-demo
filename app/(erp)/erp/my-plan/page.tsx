import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { metricValue, percentLabel } from "@/components/erp/format";
import { MonthPicker } from "@/components/erp/month-picker";
import { ErpHeader } from "@/components/erp/page-header";
import { planTone, ProgressBar, ProgressRing } from "@/components/erp/progress";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { bizToday } from "@/lib/domain/dates";
import { COMMISSION_BASIS_LABEL, METRIC_HINT, monthLabel, monthProgress, planTitle, resolveMonth, shiftMonth } from "@/lib/domain/erp";
import { seesMoney } from "@/lib/domain/policy";
import { money } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { myPlan } from "@/lib/server/dal/erp";

export const metadata: Metadata = { title: "Мой план" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Фраза по темпу: сколько должно быть выполнено к сегодняшнему дню при ровном темпе. */
function paceMessage(percent: number, pacePercent: number, finished: boolean): { text: string; tone: "success" | "warning" | "neutral" } {
  if (percent >= 100) return { text: finished ? "План закрыт. Отличная работа!" : "План уже закрыт — дальше только бонусы выше.", tone: "success" };
  if (finished) return { text: `Месяц закончился на ${percentLabel(percent)}.`, tone: "neutral" };
  if (pacePercent <= 0) return { text: "Месяц ещё не начался.", tone: "neutral" };
  const ratio = percent / pacePercent;
  if (ratio >= 1.1) return { text: `Вы опережаете темп: к этому дню нужно было ${percentLabel(pacePercent)}.`, tone: "success" };
  if (ratio >= 0.8) return { text: `Идёте в темпе: к этому дню нужно ${percentLabel(pacePercent)}.`, tone: "neutral" };
  return { text: `Отставание от темпа: к этому дню нужно ${percentLabel(pacePercent)}. Ещё можно нагнать!`, tone: "warning" };
}

/** «Мой план»: прогресс по каждому плану в игровой форме, ступени бонуса и прогноз выплаты за месяц. */
export default async function MyPlanPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin", "manager");
  if (!seesMoney(user)) redirect("/workshop");
  const sp = await searchParams;
  const month = resolveMonth(typeof sp.m === "string" ? sp.m : null);
  const data = await myPlan(user, month);
  // закрытый месяц — показываем, что зафиксировано в расчётном листе, а не сегодняшний пересчёт
  const slip = data.payslip;
  const calc = slip ? { ...data, base_salary: slip.base_salary, commission: slip.commission, commission_percent: slip.commission_percent, commission_basis: slip.commission_basis, commission_base_amount: slip.commission_base_amount, kpi_bonus: slip.kpi_bonus, advances_outstanding: slip.advances_outstanding, advance_deducted: slip.advance_deducted, advance_carry: slip.advances_outstanding - slip.advance_deducted, total: slip.total, plans: slip.plans, has_compensation: true } : data;
  const pace = monthProgress(month);
  const pacePercent = pace.total ? (pace.passed / pace.total) * 100 : 0;
  const finished = pace.passed >= pace.total && bizToday().slice(0, 7) > month;
  const maxMonth = shiftMonth(bizToday().slice(0, 7), 12);
  const closedTiers = calc.plans.flatMap((p) => p.tiers.filter((t) => t.reached));

  return (
    <div className="mx-auto max-w-5xl">
      <ErpHeader eyebrow="Мой план" title={`Мой план на ${monthLabel(month).toLowerCase()}`}>
        <MonthPicker month={month} max={maxMonth} />
      </ErpHeader>

      {calc.plans.length === 0 ? (
        <Card>
          <EmptyState title="На этот месяц план не поставлен" text="Руководитель ставит планы в ERP. Как только план появится, здесь будет прогресс и бонус за него." />
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {calc.plans.map((p) => {
            const tone = planTone(p.percent, pacePercent);
            const next = p.tiers.find((t) => !t.reached) ?? null;
            const msg = paceMessage(p.percent, pacePercent, finished);
            const reached = p.tiers.filter((t) => t.reached).at(-1);
            return (
              <Card key={p.id}>
                <CardHeader eyebrow={reached ? `Ступень ${percentLabel(reached.threshold_percent)} взята` : p.shared ? "Доля общего плана" : "План"} title={planTitle(p.metric, p.door_kind, p.title)} />
                <div className="p-5">
                  <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
                    <ProgressRing percent={p.percent} tone={tone} label={planTitle(p.metric, p.door_kind, p.title)}>
                      <span className={cn("font-display text-3xl font-semibold tabular-nums", tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : "text-ink")}>{percentLabel(p.percent)}</span>
                      <span className="text-xs text-subtle">выполнено</span>
                    </ProgressRing>
                    <div className="min-w-0 flex-1 text-center sm:text-left">
                      <div className="font-display text-2xl font-semibold tabular-nums">{metricValue(p.metric, p.achieved)}</div>
                      <div className="text-sm text-muted">из {metricValue(p.metric, p.target)}</div>
                      <p className={cn("mt-3 text-sm", msg.tone === "success" ? "text-success" : msg.tone === "warning" ? "text-warning" : "text-muted")}>{msg.text}</p>
                      {next ? (
                        <p className="mt-2 text-sm">
                          До ступени {percentLabel(next.threshold_percent)} осталось <span className="font-semibold">{metricValue(p.metric, Math.max(0, next.target_value - p.achieved))}</span>
                          {next.bonus > 0 ? (
                            <>
                              {" "}
                              — бонус <span className="font-semibold text-success">{money(next.bonus)}</span>
                            </>
                          ) : null}
                        </p>
                      ) : null}
                      <p className="mt-2 text-xs text-subtle">{METRIC_HINT[p.metric]}</p>
                    </div>
                  </div>

                  {p.tiers.length ? (
                    <ol className="mt-5 space-y-2" aria-label="Ступени бонуса">
                      {p.tiers.map((t) => (
                        <li key={t.threshold_percent} className={cn("flex items-center gap-3 rounded-md border px-3 py-2 text-sm", t.reached ? "border-success/40 bg-success-soft" : "border-rule")}>
                          <span className={cn("inline-flex size-7 shrink-0 items-center justify-center rounded-pill text-xs font-bold", t.reached ? "bg-success text-white" : "bg-sunken text-muted")} aria-hidden="true">
                            {t.reached ? "✓" : "•"}
                          </span>
                          <span className="min-w-0 flex-1 whitespace-nowrap">
                            <span className="font-semibold">{percentLabel(t.threshold_percent)}</span> <span className="text-muted">· {metricValue(p.metric, t.target_value)}</span>
                          </span>
                          <span className={cn("font-semibold tabular-nums", t.reached ? "text-success" : "text-ink")}>{money(t.bonus)}</span>
                          <ProgressBar percent={(p.achieved / Math.max(t.target_value, 1)) * 100} tone={t.reached ? "success" : "accent"} className="hidden w-24 sm:block" label={`До ступени ${percentLabel(t.threshold_percent)}`} />
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="mt-4 text-sm text-subtle">У этого плана нет ступеней бонуса — он для контроля.</p>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Card className="mt-4">
        <CardHeader
          eyebrow={slip ? "Закрыто" : "Прогноз"}
          title={`Что я получу за ${monthLabel(month).toLowerCase()}`}
          actions={
            <>
              {slip ? <Badge tone="success">Месяц закрыт</Badge> : null}
              {closedTiers.length ? <Badge tone="success">Ступеней взято: {closedTiers.length}</Badge> : null}
            </>
          }
        />
        <div className="p-5">
          {calc.has_compensation ? (
            <dl className="divide-y divide-rule text-sm">
              <div className="flex items-baseline justify-between gap-3 py-2">
                <dt className="text-muted">Оклад</dt>
                <dd className="font-semibold tabular-nums">{money(calc.base_salary)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2">
                <dt className="text-muted">
                  Процент {calc.commission_percent} % {COMMISSION_BASIS_LABEL[calc.commission_basis]} ({money(calc.commission_base_amount)})
                </dt>
                <dd className="font-semibold tabular-nums">{money(calc.commission)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2">
                <dt className="text-muted">Бонус за планы</dt>
                <dd className={cn("font-semibold tabular-nums", calc.kpi_bonus > 0 && "text-success")}>{money(calc.kpi_bonus)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2">
                <dt className="text-muted">
                  Удержание аванса{calc.advance_carry > 0 ? ` (остаток ${money(calc.advance_carry)} перейдёт на следующий месяц)` : ""}
                </dt>
                <dd className="font-semibold tabular-nums">{calc.advance_deducted > 0 ? `−${money(calc.advance_deducted)}` : money(0)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-3">
                <dt className="font-semibold">Итого к выплате</dt>
                <dd className="font-display text-2xl font-semibold tabular-nums">{money(calc.total)}</dd>
              </div>
            </dl>
          ) : (
            <p className="text-sm text-muted">Оклад и процент ещё не заданы — прогноз появится, когда руководитель заполнит их в разделе «Зарплата».</p>
          )}
          <p className="mt-3 text-xs text-subtle">
            {slip ? "Месяц закрыт руководителем — это зафиксированный расчёт." : "Прогноз считается по текущим цифрам и обновляется с каждой сделкой и оплатой. Итог фиксирует руководитель при закрытии месяца."}
          </p>
        </div>
      </Card>
    </div>
  );
}
