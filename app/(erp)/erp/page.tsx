import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ErpHeader } from "@/components/erp/page-header";
import { PeriodPills } from "@/components/erp/period-pills";
import { erpHomeFor } from "@/components/shell/erp-nav";
import Link from "next/link";
import { BarList } from "@/components/reports/bar-list";
import { LineChart } from "@/components/reports/line-chart";
import { StatList } from "@/components/reports/stat-list";
import { StatTile } from "@/components/reports/stat-tile";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { breakdownHref } from "@/lib/domain/erp";
import { bucketLabel, resolvePeriod } from "@/lib/domain/periods";
import { count, money, pct } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { financeReport } from "@/lib/server/dal/erp";

export const metadata: Metadata = { title: "Финансы" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Главная ERP для руководителя: поступления, выручка, расходы, зарплата, прибыль и «финансовые проценты» за период.
 * Менеджер и цех попадают на свою главную.
 */
export default async function ErpHomePage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin", "manager");
  if (user.role !== "admin") redirect(erpHomeFor(user.role, user.team));
  const sp = await searchParams;
  const param = (k: string) => (typeof sp[k] === "string" && (sp[k] as string).length <= 100 ? (sp[k] as string) : null);
  const period = resolvePeriod({ p: param("p") ?? "month", from: param("from"), to: param("to") });
  const r = await financeReport(user, period.fromDate, period.toDate);

  const expensesTotal = r.expenses.reduce((n, e) => n + e.sum, 0);
  const payroll = r.payroll.closed + r.payroll.estimated;
  const costs = expensesTotal + payroll;
  const profit = r.payments - costs;
  const revenueShare = r.managers.reduce((n, m) => n + m.revenue_won, 0);
  const rent = r.expenses.filter((e) => e.kind === "rent").reduce((n, e) => n + e.sum, 0);
  const utilities = r.expenses.filter((e) => e.kind === "utilities").reduce((n, e) => n + e.sum, 0);
  const office = r.expenses.filter((e) => e.place === "office").reduce((n, e) => n + e.sum, 0);
  const workshop = r.expenses.filter((e) => e.place === "workshop").reduce((n, e) => n + e.sum, 0);
  const labels = r.months.map((m) => bucketLabel(m.month, "month"));
  // расшифровка за тот же период
  const pq = period.key === "custom" ? `p=custom&from=${period.fromDate}&to=${period.toDate}` : `p=${period.key}`;

  return (
    <div className="mx-auto max-w-6xl">
      <ErpHeader eyebrow="Финансы" title="Финансы компании" />
      <PeriodPills period={{ key: period.key, fromDate: period.fromDate, toDate: period.toDate, label: period.label }} />

      <h2 className="sr-only">Итоги периода</h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile title="Поступления" value={money(r.payments)} tone={r.payments < 0 ? "danger" : "success"} sub="оплаты по сделкам минус возвраты клиентам · нажмите — откуда сумма" href={breakdownHref(null, pq, "cash")} />
        <StatTile title="Выручка (успешные сделки)" value={money(r.revenue_won)} sub={`${count(r.deals_won)} сделок · ${count(r.doors_sold)} дверей`} href={breakdownHref(null, pq, "won")} />
        <StatTile title="Расходы и зарплата" value={money(costs)} tone={costs > 0 ? "warning" : "default"} sub={`расходы ${money(expensesTotal)} · зарплата (начислено) ${money(payroll)}`} />
        <StatTile title="Прибыль" value={money(profit)} tone={profit < 0 ? "danger" : "success"} sub={r.payments > 0 ? `маржа ${pct(profit, r.payments)} от поступлений` : r.payments < 0 ? "возвратов клиентам больше, чем оплат" : "поступлений за период нет"} />
      </div>

      <Card className="mt-4">
        <CardHeader eyebrow="Динамика" title="Поступления и затраты по месяцам" />
        <div className="p-5">
          <LineChart
            title="Поступления и затраты по месяцам"
            labels={labels}
            format="money"
            series={[
              { key: "pay", label: "Поступления", color: "chart-1", values: r.months.map((m) => m.payments) },
              { key: "cost", label: "Расходы и зарплата", color: "chart-2", values: r.months.map((m) => m.expenses + m.payroll) },
            ]}
          />
          {r.payroll.open_months > 0 ? (
            <p className="mt-3 text-xs text-subtle">Зарплата считается как начислено (оклад, процент, бонус) пропорционально дням периода; за незакрытые месяцы ({count(r.payroll.open_months)}) — по текущему расчёту, в график входят только закрытые листы.</p>
          ) : null}
        </div>
      </Card>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <StatList
          title="Финансовые проценты"
          rows={[
            { label: "Маржа (прибыль от поступлений)", value: r.payments > 0 ? pct(profit, r.payments) : "—", tone: profit < 0 ? "danger" : "success" },
            { label: "Зарплата от поступлений", value: pct(payroll, r.payments) },
            { label: "Расходы от поступлений", value: pct(expensesTotal, r.payments) },
            { label: "Аренда в расходах", value: pct(rent, expensesTotal) },
            { label: "Коммунальные в расходах", value: pct(utilities, expensesTotal) },
            { label: "Офис / цех в расходах", value: `${pct(office, expensesTotal)} / ${pct(workshop, expensesTotal)}` },
            { label: "Средний чек успешной сделки", value: r.deals_won ? money(r.revenue_won / r.deals_won) : "—" },
            { label: "Изготовлено дверей", value: count(r.doors_produced), hint: "по этапу «изготовлено» из раздела «Цех»" },
          ]}
        />
        <Card>
          <CardHeader eyebrow="За период" title="Расходы по статьям" actions={<span className="text-sm text-muted">Итого: <span className="font-semibold text-ink">{money(expensesTotal)}</span></span>} />
          <div className="p-5">
            {expensesTotal > 0 ? (
              <BarList label="Расходы по статьям" items={r.expenses.filter((e) => e.sum > 0).map((e) => ({ key: e.id, label: e.name, value: e.sum, display: `${pct(e.sum, expensesTotal)} · ${money(e.sum)}` }))} />
            ) : (
              <EmptyState title="Расходов за период нет" text="Внесите аренду и коммунальные в разделе «Расходы»." />
            )}
          </div>
        </Card>
        <Card>
          <CardHeader
            eyebrow="За период"
            title="Продажи по менеджерам"
            actions={
              <Link href={breakdownHref(null, pq)} className="text-sm font-medium text-accent hover:underline">
                Расшифровка
              </Link>
            }
          />
          <div className="p-5">
            {r.managers.length ? (
              <BarList
                label="Выручка по менеджерам"
                items={r.managers.map((m) => ({
                  key: m.id,
                  label: m.name,
                  value: m.revenue_won,
                  display: `${pct(m.revenue_won, revenueShare)} · ${money(m.revenue_won)}`,
                  secondary: `${count(m.deals_won)} сделок · поступления ${money(m.payments)}`,
                  href: breakdownHref(m.id, pq),
                }))}
              />
            ) : (
              <EmptyState title="Успешных сделок за период нет" />
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
