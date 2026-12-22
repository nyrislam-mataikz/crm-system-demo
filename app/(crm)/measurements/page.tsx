import type { Metadata } from "next";
import Link from "next/link";
import { badgeOf } from "@/components/measurements/view";
import { visitWhen } from "@/components/measurements/visit-card";
import { Badge } from "@/components/ui/badge";
import { Card, EmptyState } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { formatDateRu, plural, toBizParts } from "@/lib/domain/dates";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { requireRole } from "@/lib/server/auth";
import { countMeasurements, listMeasurements, type MeasurementFilter, type MeasurementListItem } from "@/lib/server/dal/measurements";

export const metadata: Metadata = { title: "Замеры" };

const TABS: { key: MeasurementFilter; label: string }[] = [
  { key: "pending", label: "Ждут назначения" },
  { key: "scheduled", label: "Назначены" },
  { key: "done", label: "Выполнены" },
];

function Row({ m }: { m: MeasurementListItem }) {
  const badge = badgeOf(m);
  const name = m.header.customerName ?? m.contactName ?? "Без имени";
  const place = [m.header.city, m.header.address ?? m.dealAddress].filter(Boolean).join(", ");
  // ждущий назначения замер назначают из карточки сделки; остальные открываются бланком
  const href = m.status === "pending" && m.dealNumber ? `/deals/${m.dealNumber}` : `/measurements/${m.id}`;
  return (
    <li>
      <Link href={href} className="flex flex-col gap-1.5 px-5 py-3.5 hover:bg-sunken sm:flex-row sm:items-center sm:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-semibold">{name}</span>
            {m.dealNumber ? <span className="text-sm text-muted">{formatDealNumber(m.dealNumber)}</span> : null}
          </div>
          <div className="truncate text-sm text-muted">{place || "Адрес не указан"}</div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm sm:justify-end sm:text-right">
          {m.status === "scheduled" && m.scheduledStart ? (
            <span>
              {visitWhen(m.scheduledStart)} <span className="text-muted">· {m.measurerName}</span>
            </span>
          ) : null}
          {m.status === "done" ? (
            <span className="text-muted">
              {m.doneAt ? formatDateRu(toBizParts(new Date(m.doneAt)).date) : ""} · {m.measurerName} · {m.doors.length} {plural(m.doors.length, "дверь", "двери", "дверей")}
            </span>
          ) : null}
          {badge && m.status !== "done" ? <Badge tone={badge.tone}>{badge.label}</Badge> : null}
          {m.status === "done" && m.completedLate ? <Badge tone="warning">позже срока</Badge> : null}
        </div>
      </Link>
    </li>
  );
}

export default async function MeasurementsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("admin", "manager");
  const raw = (await searchParams).tab;
  const tab: MeasurementFilter = raw === "scheduled" || raw === "done" ? raw : "pending";
  const [items, counts] = await Promise.all([listMeasurements(user, tab), countMeasurements(user)]);

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-5">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Выезды</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Замеры</h1>
      </div>
      <nav className="mb-4 flex gap-1 overflow-x-auto" aria-label="Статус замера">
        {TABS.map((t) => {
          const n = t.key === "done" ? null : counts[t.key];
          return (
            <Link
              key={t.key}
              href={t.key === "pending" ? "/measurements" : `/measurements?tab=${t.key}`}
              aria-current={tab === t.key ? "page" : undefined}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-pill px-3.5 py-1.5 text-sm font-medium",
                tab === t.key ? "bg-inverse text-ink-inverse" : "text-muted hover:bg-sunken",
              )}
            >
              {t.label}
              {n ? <span className={cn("tabular-nums", tab === t.key ? "opacity-80" : "text-subtle")}>{n}</span> : null}
            </Link>
          );
        })}
      </nav>
      <Card>
        {items.length ? (
          <ul className="divide-y divide-rule">
            {items.map((m) => (
              <Row key={m.id} m={m} />
            ))}
          </ul>
        ) : (
          <EmptyState
            title={tab === "pending" ? "Все замеры назначены" : tab === "scheduled" ? "Назначенных замеров нет" : "Выполненных замеров пока нет"}
            text={tab === "pending" ? "Замер появляется после первой предоплаты — сразу со сроком. Назначают его из карточки сделки." : undefined}
          />
        )}
      </Card>
    </div>
  );
}
