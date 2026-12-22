import type { Metadata } from "next";
import { MonthPicker } from "@/components/erp/month-picker";
import { ErpHeader } from "@/components/erp/page-header";
import { BarList } from "@/components/reports/bar-list";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { bizToday, plural } from "@/lib/domain/dates";
import { monthLabel, resolveMonth, shiftMonth } from "@/lib/domain/erp";
import { toTiyn } from "@/lib/domain/money";
import { money, pct } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { listExpenseCategories, listExpenses } from "@/lib/server/dal/erp";
import { ExpenseDialogButton, ExpenseList } from "./list";

export const metadata: Metadata = { title: "Расходы" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Расходы за месяц (руководитель): аренда и коммунальные офиса и цеха, прочее; итоги по статьям. */
export default async function ExpensesPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin");
  const sp = await searchParams;
  const month = resolveMonth(typeof sp.m === "string" ? sp.m : null);
  const [categories, expenses] = await Promise.all([listExpenseCategories(user), listExpenses(user, month)]);
  const byCat = new Map<string, bigint>();
  let total = 0n;
  for (const e of expenses) {
    const t = toTiyn(e.amount);
    total += t;
    byCat.set(e.categoryId, (byCat.get(e.categoryId) ?? 0n) + t);
  }
  const asNumber = (t: bigint) => Number(t) / 100;

  return (
    <div className="mx-auto max-w-5xl">
      <ErpHeader eyebrow="Расходы" title={`Расходы за ${monthLabel(month).toLowerCase()}`}>
        <MonthPicker month={month} max={shiftMonth(bizToday().slice(0, 7), 12)} />
        <ExpenseDialogButton categories={categories} />
      </ErpHeader>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card>
          <CardHeader eyebrow="По статьям" title={money(asNumber(total))} />
          <div className="p-5">
            {total > 0n ? (
              <BarList
                label="Расходы по статьям"
                items={categories
                  .filter((c) => (byCat.get(c.id) ?? 0n) > 0n)
                  .map((c) => ({ key: c.id, label: c.name, value: asNumber(byCat.get(c.id) ?? 0n), display: `${pct(asNumber(byCat.get(c.id) ?? 0n), asNumber(total))} · ${money(asNumber(byCat.get(c.id) ?? 0n))}` }))}
              />
            ) : (
              <EmptyState title="За месяц расходов нет" text="Добавьте аренду и коммунальные услуги офиса и цеха." />
            )}
          </div>
        </Card>
        <Card>
          <CardHeader eyebrow="Записи" title={`${expenses.length} ${plural(expenses.length, "запись", "записи", "записей")}`} />
          <ExpenseList expenses={expenses} categories={categories} />
        </Card>
      </div>
    </div>
  );
}
