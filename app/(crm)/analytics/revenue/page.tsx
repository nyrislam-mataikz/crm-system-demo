import type { Metadata } from "next";
import Link from "next/link";
import { StageDot } from "@/components/deals/bits";
import { ReportHeader } from "@/components/reports/report-header";
import { StatTile } from "@/components/reports/stat-tile";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { formatDateRu, plural } from "@/lib/domain/dates";
import type { ColorKey } from "@/lib/domain/stages";
import { count, money } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { salesReport } from "@/lib/server/dal/reports";
import { reportContext, type SearchParams } from "@/lib/server/report-context";

export const metadata: Metadata = { title: "Продажи" };

/**
 * Продажи по внесённой оплате: сколько сделок стали продажами (первая оплата за период), на какую сумму, сколько денег
 * поступило, по менеджерам и списком. Не зависит от того, куда двигали карточки.
 */
export default async function RevenueReportPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin", "manager");
  const ctx = await reportContext(user, searchParams);
  const r = await salesReport(user, ctx.period, ctx.scope);
  const t = r.totals;
  const withAmount = t.sales - t.no_amount;
  const avg = withAmount > 0 ? t.sales_sum / withAmount : 0;

  return (
    <>
      <ReportHeader title="Продажи" ctx={ctx} isAdmin={user.role === "admin"} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          title="Продажи"
          value={count(t.sales)}
          tone="accent"
          sub={<div>{plural(t.sales, "сделка", "сделки", "сделок")} с первой оплатой за период</div>}
        />
        <StatTile
          title="Сумма продаж"
          value={money(t.sales_sum)}
          sub={
            <>
              <div>по сумме сделок</div>
              {t.no_amount ? <div className="text-warning">у {count(t.no_amount)} сделок сумма не указана</div> : null}
            </>
          }
        />
        <StatTile title="Средний чек" value={money(avg)} sub={<div>сумма продаж ÷ число продаж</div>} />
        <StatTile
          title="Поступило денег"
          value={money(t.received)}
          tone="success"
          sub={
            <>
              <div>оплаты: {money(t.incoming)}</div>
              {t.refunds ? <div className="text-danger">возвраты: − {money(t.refunds)}</div> : <div>с доплатами по прошлым продажам</div>}
            </>
          }
        />
      </div>

      {r.managers.length > 1 || (user.role === "admin" && r.managers.length > 0) ? (
        <Card className="mt-4 overflow-x-auto">
          <CardHeader eyebrow="За период" title="По менеджерам" />
          <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-sunken text-left text-[11px] uppercase tracking-eyebrow text-subtle">
              <tr>
                <th className="px-5 py-3 font-semibold">Менеджер</th>
                <th className="px-3 py-3 text-right font-semibold">Продажи</th>
                <th className="px-3 py-3 text-right font-semibold">Сумма продаж</th>
                <th className="px-5 py-3 text-right font-semibold">Поступило</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {r.managers.map((m) => (
                <tr key={m.id ?? "none"}>
                  <td className="px-5 py-3 font-semibold">{m.name ?? "Без ответственного"}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{count(m.sales)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{money(m.sales_sum)}</td>
                  <td className="px-5 py-3 text-right tabular-nums">{money(m.received)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      <Card className="mt-4">
        <CardHeader eyebrow={ctx.period.label} title={`Продажи списком · ${count(t.sales)}`} />
        {r.list.length === 0 ? (
          <EmptyState title="Продаж за период нет" text="Продажа появляется здесь, когда по сделке внесена первая оплата." />
        ) : (
          <>
            {/* на компьютере — таблица */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[860px] text-sm">
                <thead className="bg-sunken text-left text-[11px] uppercase tracking-eyebrow text-subtle">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Первая оплата</th>
                    <th className="px-3 py-3 font-semibold">Сделка</th>
                    <th className="px-3 py-3 font-semibold">Менеджер</th>
                    <th className="px-3 py-3 text-right font-semibold">Сумма сделки</th>
                    <th className="px-3 py-3 text-right font-semibold">Оплачено</th>
                    <th className="px-3 py-3 text-right font-semibold">Остаток</th>
                    <th className="px-5 py-3 font-semibold">Этап сейчас</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule">
                  {r.list.map((s) => {
                    const left = s.amount !== null ? s.amount - s.paid : null;
                    return (
                      <tr key={s.number}>
                        <td className="whitespace-nowrap px-5 py-3 tabular-nums">{formatDateRu(s.paid_on)}</td>
                        <td className="px-3 py-3">
                          <Link href={`/deals/${s.number}`} className="font-semibold text-accent hover:underline">
                            № {s.number}
                          </Link>
                          <div className="max-w-56 truncate text-xs text-muted">{s.client || "Без имени"}</div>
                        </td>
                        <td className="px-3 py-3">{s.owner ?? "—"}</td>
                        <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{s.amount !== null ? money(s.amount) : <span className="text-warning">не указана</span>}</td>
                        <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{money(s.paid)}</td>
                        <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{left === null ? "—" : left > 0 ? money(left) : "оплачено"}</td>
                        <td className="px-5 py-3">
                          <span className="inline-flex items-center gap-2">
                            {s.stage_color ? <StageDot colorKey={s.stage_color as ColorKey} /> : null}
                            {s.stage ?? "—"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {/* на телефоне — карточки */}
            <ul className="divide-y divide-rule md:hidden">
              {r.list.map((s) => (
                <li key={s.number} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <Link href={`/deals/${s.number}`} className="font-semibold text-accent">
                      № {s.number} · {s.client || "Без имени"}
                    </Link>
                    <span className="shrink-0 text-xs text-muted">{formatDateRu(s.paid_on)}</span>
                  </div>
                  <div className="mt-1 text-sm text-muted">
                    {s.amount !== null ? money(s.amount) : "сумма не указана"} · оплачено {money(s.paid)}
                    {s.owner ? ` · ${s.owner}` : ""}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>

      <p className="mt-3 text-xs text-subtle">
        Продажа — сделка, по которой внесена первая оплата (предоплата или доплата); считается в день этой оплаты. Отменённые оплаты (сторно) не
        учитываются, сделка с полным возвратом — не продажа. Перенос карточки в «Успешно» без оплаты сюда не попадает. «Поступило денег» — все оплаты
        за период, включая доплаты по прошлым продажам, минус возвраты.
      </p>
    </>
  );
}
