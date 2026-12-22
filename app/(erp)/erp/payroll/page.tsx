import type { Metadata } from "next";
import { MonthPicker } from "@/components/erp/month-picker";
import { ErpHeader } from "@/components/erp/page-header";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { bizToday } from "@/lib/domain/dates";
import { monthLabel, monthPeriodQuery, resolveMonth, shiftMonth } from "@/lib/domain/erp";
import { money } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { payrollReport } from "@/lib/server/dal/erp";
import { PayrollRowCard, PayrollUnsetList } from "./rows";

export const metadata: Metadata = { title: "Зарплата" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Зарплата за месяц (руководитель): оклад и процент, авансы, бонус по планам, закрытие месяца. */
export default async function PayrollPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin");
  const sp = await searchParams;
  const month = resolveMonth(typeof sp.m === "string" ? sp.m : null);
  const rows = await payrollReport(user, month);
  const total = rows.reduce((n, r) => n + (r.payslip ? r.payslip.total : r.calc.total), 0);
  const gross = rows.reduce((n, r) => n + (r.payslip ? r.payslip.base_salary + r.payslip.commission + r.payslip.kpi_bonus : r.calc.gross), 0);
  const closed = rows.filter((r) => r.payslip).length;
  const current = bizToday().slice(0, 7);
  // полный расчёт — у кого задан оклад, есть авансы или закрыт лист; остальные — коротким списком
  const unset = rows.filter((r) => !r.payslip && !r.calc.has_compensation && r.advances.length === 0);
  const withPay = rows.filter((r) => !unset.includes(r));

  return (
    <div className="mx-auto max-w-6xl">
      <ErpHeader eyebrow="Зарплата" title={`Зарплата за ${monthLabel(month).toLowerCase()}`}>
        <MonthPicker month={month} max={shiftMonth(current, 12)} />
      </ErpHeader>

      <Card className="mb-4">
        <CardHeader eyebrow="Итого" title={`К выплате: ${money(total)}`} actions={<span className="text-sm text-muted">Начислено: {money(gross)} · закрыто листов: {closed} из {rows.length}</span>} />
        <div className="p-5 text-sm text-muted">
          Зарплата = оклад + процент от продаж + бонус за планы − удержание аванса. Аванс удерживается только из оклада; что не поместилось — переходит на следующий месяц.
          Закрыть можно только закончившийся месяц (по порядку); закрытие фиксирует расчёт — после него планы и цифры этого месяца не меняются (ошибку можно исправить аннулированием листа).
        </div>
      </Card>

      {rows.length === 0 ? (
        <Card>
          <EmptyState title="Сотрудников нет" />
        </Card>
      ) : (
        <div className="space-y-4">
          {withPay.map((r) => (
            <PayrollRowCard key={`${r.id}-${month}`} row={r} month={month} canClose={month < current} periodQuery={monthPeriodQuery(month)} />
          ))}
          <PayrollUnsetList rows={unset} month={month} />
        </div>
      )}
    </div>
  );
}
