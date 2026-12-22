import type { Metadata } from "next";
import Link from "next/link";
import { BarList } from "@/components/reports/bar-list";
import { LineChart } from "@/components/reports/line-chart";
import { ReportHeader } from "@/components/reports/report-header";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { bucketLabel, type Bucket } from "@/lib/domain/periods";
import type { ColorKey } from "@/lib/domain/stages";
import { plural } from "@/lib/domain/dates";
import { count, money, pct } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { funnelReport, managersReport, seriesReport } from "@/lib/server/dal/reports";
import { reportContext, type SearchParams } from "@/lib/server/report-context";

export const metadata: Metadata = { title: "Сводный отчёт" };

const BUCKETS: { key: Bucket; label: string }[] = [
  { key: "day", label: "По дням" },
  { key: "week", label: "По неделям" },
  { key: "month", label: "По месяцам" },
];

/** Сводный отчёт (как в amoCRM): динамика сделок и поступлений, распределение по этапам и менеджерам. */
export default async function SummaryReportPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin", "manager");
  const ctx = await reportContext(user, searchParams);
  const requested = ctx.param("bucket");
  const bucket: Bucket = requested === "day" || requested === "week" || requested === "month" ? requested : ctx.period.bucket;
  const [series, funnel, managers] = await Promise.all([
    seriesReport(user, ctx.period, ctx.scope, bucket),
    funnelReport(user, ctx.period, ctx.scope),
    managersReport(user, ctx.period, ctx.scope),
  ]);
  const labels = series.map((p) => bucketLabel(p.bucket, bucket));
  const open = funnel.stages.filter((s) => s.kind === "open");
  const openTotal = open.reduce((n, s) => n + s.now, 0);
  const managersNew = managers.reduce((n, m) => n + m.new, 0);
  const bucketHref = (b: Bucket) => {
    const q = new URLSearchParams(ctx.qs);
    q.set("bucket", b);
    return `?${q.toString()}`;
  };

  return (
    <>
      <ReportHeader title="Сводный отчёт" ctx={ctx} isAdmin={user.role === "admin"} />

      <Card>
        <CardHeader
          eyebrow="Динамика"
          title="Новые и успешные сделки"
          actions={
            <div className="flex gap-0.5 rounded-pill border border-rule p-1" role="group" aria-label="Разбивка">
              {BUCKETS.map((b) => (
                <Link
                  key={b.key}
                  href={bucketHref(b.key)}
                  scroll={false}
                  aria-current={b.key === bucket ? "true" : undefined}
                  className={cn("rounded-pill px-3 py-1 text-sm font-medium", b.key === bucket ? "bg-ink text-ink-inverse" : "text-muted hover:text-ink")}
                >
                  {b.label}
                </Link>
              ))}
            </div>
          }
        />
        <div className="p-5">
          <LineChart
            title="Новые и успешные сделки по периодам"
            labels={labels}
            format="count"
            series={[
              { key: "new", label: "Новые", color: "chart-1", values: series.map((p) => p.new) },
              { key: "won", label: "Успешные", color: "chart-2", values: series.map((p) => p.won) },
            ]}
          />
        </div>
      </Card>

      <Card className="mt-4">
        <CardHeader eyebrow="Деньги" title="Поступления" actions={<span className="text-sm text-muted">Итого: <span className="font-semibold text-ink">{money(series.reduce((n, p) => n + p.payments, 0))}</span></span>} />
        <div className="p-5">
          <LineChart title="Поступления по периодам" labels={labels} format="money" series={[{ key: "payments", label: "Поступления", color: "chart-1", values: series.map((p) => p.payments) }]} />
        </div>
      </Card>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader eyebrow="Сейчас" title="Этапы продаж" actions={<span className="text-sm text-muted">В работе: <span className="font-semibold text-ink">{count(openTotal)}</span></span>} />
          <div className="p-5">
            {openTotal ? (
              <BarList
                label="Открытые сделки по этапам"
                items={open.map((s) => ({
                  key: s.id,
                  label: s.name,
                  dot: s.color as ColorKey,
                  value: s.now,
                  display: `${pct(s.now, openTotal)} · ${count(s.now)}`,
                  secondary: s.now_sum ? money(s.now_sum) : undefined,
                }))}
              />
            ) : (
              <EmptyState title="Открытых сделок нет" />
            )}
          </div>
        </Card>
        <Card>
          <CardHeader eyebrow="За период" title="Сделки по менеджерам" />
          <div className="p-5">
            {managers.length ? (
              <BarList
                label="Новые сделки за период по ответственным"
                items={managers.map((m) => ({
                  key: m.id ?? "none",
                  label: m.name ?? "Без ответственного",
                  value: m.new,
                  display: `${count(m.new)} ${plural(m.new, "новая", "новые", "новых")}${managersNew ? ` · ${pct(m.new, managersNew)}` : ""}`,
                  secondary:
                    [m.won ? `успешных ${count(m.won)}${m.won_sum ? ` на ${money(m.won_sum)}` : ""}` : null, m.lost ? `отказов ${count(m.lost)}` : null]
                      .filter(Boolean)
                      .join(" · ") || undefined,
                }))}
              />
            ) : (
              <EmptyState title="За период сделок нет" />
            )}
          </div>
        </Card>
      </div>
    </>
  );
}
