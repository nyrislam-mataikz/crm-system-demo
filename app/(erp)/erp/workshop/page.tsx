import type { Metadata } from "next";
import Link from "next/link";
import { MonthPicker } from "@/components/erp/month-picker";
import { ErpHeader } from "@/components/erp/page-header";
import { percentLabel } from "@/components/erp/format";
import { planTone, ProgressBar } from "@/components/erp/progress";
import { StatTile } from "@/components/reports/stat-tile";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { bizToday } from "@/lib/domain/dates";
import { doorsWord, monthLabel, monthProgress, resolveMonth, shiftMonth } from "@/lib/domain/erp";
import { count } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { listStageOptions, workshopReport } from "@/lib/server/dal/erp";
import { getSettings } from "@/lib/server/dal/settings";
import { DoneStageForm, MachineCard, MachineDialogButton } from "./machines";

export const metadata: Metadata = { title: "Цех" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Цех: план дверей на месяц, что в производстве, станки с деталями и остатком ресурса, журнал обслуживания. */
export default async function WorkshopPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin", "manager");
  const isAdmin = user.role === "admin";
  const sp = await searchParams;
  const month = resolveMonth(typeof sp.m === "string" ? sp.m : null);
  const [r, stages, settings] = await Promise.all([workshopReport(user, month), isAdmin ? listStageOptions(user) : Promise.resolve([]), isAdmin ? getSettings(user) : Promise.resolve(null)]);
  const pace = monthProgress(month);
  const pacePercent = pace.total ? (pace.passed / pace.total) * 100 : 0;
  const tone = r.plan ? planTone(r.plan.percent, pacePercent) : "accent";
  const due = r.machines.flatMap((m) => m.parts).filter((p) => p.resource_total - p.used <= 0).length;
  const soon = r.machines.flatMap((m) => m.parts).filter((p) => p.resource_total - p.used > 0 && (p.resource_total - p.used) / p.resource_total <= 0.2).length;

  return (
    <div className="mx-auto max-w-6xl">
      <ErpHeader eyebrow="Цех" title="Цех">
        <MonthPicker month={month} max={shiftMonth(bizToday().slice(0, 7), 12)} />
        {isAdmin ? <MachineDialogButton /> : null}
      </ErpHeader>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile title={`Изготовлено за ${monthLabel(month).toLowerCase()}`} value={count(r.produced)} tone="success" sub="дверей по этапу «изготовлено»" />
        <StatTile title="Запущено в производство" value={count(r.launched)} sub="дверей за месяц" />
        <StatTile title="Сейчас в производстве" value={count(r.in_production)} sub="дверей в открытых заказах цеха" />
        <StatTile title="Детали к обслуживанию" value={count(due)} tone={due > 0 ? "danger" : soon > 0 ? "warning" : "default"} sub={soon > 0 ? `ещё ${count(soon)} скоро` : "по ресурсу деталей"} />
      </div>

      <Card className="mt-4">
        <CardHeader
          eyebrow="План цеха"
          title={r.plan ? `${doorsWord(r.produced)} из ${count(r.plan.target)}` : "План на месяц не поставлен"}
          actions={isAdmin ? <Link href={`/kpi?m=${month}`} className="text-sm font-medium text-accent hover:underline">{r.plan ? "Изменить в KPI" : "Поставить в KPI"}</Link> : null}
        />
        <div className="p-5">
          {r.plan ? (
            <>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm text-muted">{r.plan.title ?? "Изготовленные двери"}</span>
                <span className={cn("font-display text-2xl font-semibold tabular-nums", tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : "text-ink")}>{percentLabel(r.plan.percent)}</span>
              </div>
              <ProgressBar percent={r.plan.percent} tone={tone} className="mt-3" label="План цеха" />
              <p className="mt-2 text-xs text-subtle">
                К этому дню при ровном темпе — {percentLabel(pacePercent)}.
              </p>
            </>
          ) : (
            <p className="text-sm text-muted">Руководитель ставит план цеха в разделе «KPI и планы».</p>
          )}
        </div>
      </Card>

      <h2 className="mt-6 mb-3 font-display text-lg font-semibold tracking-display">Станки</h2>
      {r.machines.length === 0 ? (
        <Card>
          <EmptyState title="Станков пока нет" text={isAdmin ? "Добавьте станок, затем его детали с ресурсом (в дверях или днях)." : "Руководитель добавит станки и детали."} />
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {r.machines.map((m) => (
            <MachineCard key={m.id} machine={m} isAdmin={isAdmin} />
          ))}
        </div>
      )}

      {isAdmin && settings ? (
        <Card className="mt-6">
          <CardHeader eyebrow="Настройка" title="Какой этап считать «двери изготовлены»" />
          <div className="p-5">
            <DoneStageForm stages={stages} current={r.done_stage} version={settings.version} />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
