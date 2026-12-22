import type { Metadata } from "next";
import { requireRole } from "@/lib/server/auth";
import { listPriceRules } from "@/lib/server/dal/quotes";
import { PriceRulesTable } from "./rules-table";

export const metadata: Metadata = { title: "Прайс КП" };

export default async function PricingPage() {
  const user = await requireRole("admin");
  const rules = await listPriceRules(user, { includeInactive: true });
  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-5">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Управление</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Прайс для коммерческих предложений</h1>
        <p className="mt-1 text-sm text-muted">
          По этим ценам CRM считает КП: дверь — по покрытию, числу полотен и высоте (ступень «до … мм»), к ней — опции, фурнитура по числу петель и
          установка. Изменение цены действует на новые КП; уже составленные не меняются. Убранная строка в новые КП не попадает.
        </p>
      </div>
      <PriceRulesTable rules={rules} />
    </div>
  );
}
