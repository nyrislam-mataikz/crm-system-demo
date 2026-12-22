import type { Metadata } from "next";
import { ReportHeader } from "@/components/reports/report-header";
import { Card, EmptyState } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { count, money, moneyShort, talkTime } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { employeesReport, type EmployeeRow } from "@/lib/server/dal/reports";
import { reportContext, type SearchParams } from "@/lib/server/report-context";

export const metadata: Metadata = { title: "Отчёт по сотрудникам" };

const COLUMNS: { key: string; label: string; value: (r: EmployeeRow) => string; hint?: string; danger?: (r: EmployeeRow) => boolean }[] = [
  { key: "open", label: "В работе", value: (r) => `${count(r.open_deals)} · ${moneyShort(r.open_sum)}`, hint: "Открытые сделки и их сумма" },
  { key: "new", label: "Новые", value: (r) => count(r.new_deals), hint: "Новые сделки за период" },
  { key: "won", label: "Успешные", value: (r) => (r.won ? `${count(r.won)} · ${moneyShort(r.won_sum)}` : "0") },
  { key: "lost", label: "Отказы", value: (r) => count(r.lost) },
  { key: "tasks", label: "Задачи", value: (r) => `${count(r.tasks_open)} / ${count(r.tasks_done)}`, hint: "В работе / выполнено за период" },
  { key: "overdue", label: "Просрочено", value: (r) => count(r.tasks_overdue), danger: (r) => r.tasks_overdue > 0 },
  { key: "notes", label: "Примечания", value: (r) => count(r.notes) },
  { key: "calls", label: "Звонки", value: (r) => `${count(r.calls_in)} / ${count(r.calls_out)}`, hint: "Входящие с ответом / исходящие" },
  { key: "talk", label: "Разговоры", value: (r) => talkTime(r.talk_seconds) },
  { key: "messages", label: "Сообщения", value: (r) => count(r.messages), hint: "Отправлено клиентам из CRM" },
  { key: "payments", label: "Поступления", value: (r) => money(r.payments) },
];

/** Отчёт по сотрудникам (как в amoCRM): сделки, задачи, примечания, звонки, переписка и деньги каждого за период. */
export default async function EmployeesReportPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin", "manager");
  const ctx = await reportContext(user, searchParams);
  const rows = await employeesReport(user, ctx.period, ctx.scope);

  return (
    <>
      <ReportHeader title="Отчёт по сотрудникам" ctx={ctx} isAdmin={user.role === "admin"} />
      {rows.length === 0 ? (
        <Card>
          <EmptyState title="Нет данных" text="За этот период у сотрудников нет сделок, задач и звонков." />
        </Card>
      ) : (
        <>
          {/* на компьютере — таблица */}
          <Card className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[960px] text-sm">
              <thead className="bg-sunken text-left text-[11px] uppercase tracking-eyebrow text-subtle">
                <tr>
                  <th className="px-4 py-3 font-semibold">Сотрудник</th>
                  {COLUMNS.map((c) => (
                    <th key={c.key} className="px-3 py-3 text-right font-semibold" title={c.hint}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3">
                      <div className="font-semibold">{r.name}</div>
                      <div className="text-xs text-subtle">
                        {r.role === "admin" ? "Руководитель" : "Менеджер"}
                        {!r.active ? " · отключён" : ""}
                      </div>
                    </td>
                    {COLUMNS.map((c) => (
                      <td key={c.key} className={cn("whitespace-nowrap px-3 py-3 text-right tabular-nums", c.danger?.(r) && "font-semibold text-danger")}>
                        {c.value(r)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          {/* на телефоне — карточки */}
          <ul className="space-y-3 md:hidden">
            {rows.map((r) => (
              <li key={r.id} className="rounded-lg border border-rule bg-raised p-4">
                <div className="mb-2 font-semibold">{r.name}</div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  {COLUMNS.map((c) => (
                    <div key={c.key}>
                      <dt className="text-[11px] uppercase tracking-eyebrow text-subtle">{c.label}</dt>
                      <dd className={cn("tabular-nums", c.danger?.(r) && "font-semibold text-danger")}>{c.value(r)}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-subtle">Задачи — «в работе / выполнено за период», звонки — «входящие с ответом / исходящие».</p>
        </>
      )}
    </>
  );
}
