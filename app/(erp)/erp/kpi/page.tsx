import type { Metadata } from "next";
import Link from "next/link";
import { ErpHeader } from "@/components/erp/page-header";
import { MonthPicker } from "@/components/erp/month-picker";
import { buttonClass } from "@/components/ui/button";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { bizToday } from "@/lib/domain/dates";
import { breakdownHref, monthPeriodQuery, monthProgress, resolveMonth, shiftMonth } from "@/lib/domain/erp";
import { requireRole } from "@/lib/server/auth";
import { kpiReport, listEmployees, teamPlans, workshopReport } from "@/lib/server/dal/erp";
import { PlanCard, PlanDialogButton, TeamPlansCard, WorkshopPlanCard } from "./plans";

export const metadata: Metadata = { title: "KPI и планы" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** KPI команды (руководитель): общий план лидов, планы каждого менеджера на месяц, прогресс, ступени и бонус; план цеха. */
export default async function KpiPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin");
  const sp = await searchParams;
  const month = resolveMonth(typeof sp.m === "string" ? sp.m : null);
  const [rows, employees, workshop, team] = await Promise.all([kpiReport(user, month), listEmployees(user), workshopReport(user, month), teamPlans(user, month)]);
  const sales = employees.filter((e) => e.team === "sales");
  // карточки — у кого есть планы; менеджеры без плана — коротким списком; руководители без плана не показываются
  // (поставить план руководителю можно кнопкой «Новый план»)
  const withPlans = rows.filter((r) => r.plans.length > 0);
  const withoutPlans = rows.filter((r) => r.plans.length === 0 && r.active && r.role === "manager");
  const pace = monthProgress(month);
  const pacePercent = pace.total ? (pace.passed / pace.total) * 100 : 0;
  const maxMonth = shiftMonth(bizToday().slice(0, 7), 12);
  // «откуда цифры» — расшифровка сделками за этот месяц (будущий месяц — цифр ещё нет)
  const pq = monthPeriodQuery(month);
  const sourceLink = (id: string) =>
    pq ? (
      <Link href={breakdownHref(id, pq)} className={buttonClass("ghost", "sm")}>
        Откуда цифры
      </Link>
    ) : null;

  return (
    <div className="mx-auto max-w-6xl">
      <ErpHeader eyebrow="KPI" title="Планы и KPI">
        <MonthPicker month={month} max={maxMonth} />
        <PlanDialogButton month={month} employees={sales} />
      </ErpHeader>

      <div className="space-y-4">
        <TeamPlansCard month={month} plans={team} employees={sales} pacePercent={pacePercent} />
        <WorkshopPlanCard key={`${month}-${workshop.plan?.id ?? "new"}`} month={month} plan={workshop.plan} produced={workshop.produced} pacePercent={pacePercent} />
        {rows.filter((r) => r.role === "manager").length === 0 && withPlans.length === 0 ? (
          <Card>
            <EmptyState title="Нет сотрудников отдела продаж" text="Планы ставятся менеджерам продаж (команда «Продажи» в CRM)." />
          </Card>
        ) : null}
        {withPlans.map((r) => (
          <Card key={r.id}>
            <CardHeader eyebrow={!r.active ? "Отключён" : r.role === "admin" ? "Руководитель" : "Менеджер"} title={r.name} actions={
                <>
                  {sourceLink(r.id)}
                  {r.active ? <PlanDialogButton month={month} employees={sales} employeeId={r.id} compact /> : null}
                </>
              }
            />
            <div className="p-5">
              <div className="grid gap-4 md:grid-cols-2">
                {r.plans.map((p) => (
                  <PlanCard key={`${p.id}-${p.shared}`} plan={p} pacePercent={pacePercent} editable own={r.active ? { employeeId: r.id, month, employees: sales } : undefined} />
                ))}
              </div>
            </div>
          </Card>
        ))}
        {withoutPlans.length ? (
          <Card>
            <CardHeader eyebrow="Без плана" title={`Менеджеры без плана на месяц · ${withoutPlans.length}`} />
            <ul className="divide-y divide-rule">
              {withoutPlans.map((r) => (
                <li key={r.id} className="flex items-center gap-3 px-5 py-3">
                  <span className="min-w-0 flex-1 font-semibold">{r.name}</span>
                  {sourceLink(r.id)}
                  <PlanDialogButton month={month} employees={sales} employeeId={r.id} compact />
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
