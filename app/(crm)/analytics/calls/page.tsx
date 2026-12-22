import type { Metadata } from "next";
import Link from "next/link";
import { RecordingPlayer } from "@/components/calls/recording-player";
import { ReportHeader } from "@/components/reports/report-header";
import { StackedBars } from "@/components/reports/stacked-bars";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { callFailed, callResultShort, formatDuration } from "@/lib/calls/format";
import { cn } from "@/lib/cn";
import { formatDayMonth, toBizParts } from "@/lib/domain/dates";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { formatPhone } from "@/lib/domain/phone";
import { count, talkTime } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { callsLog, callsReport, type CallFilter } from "@/lib/server/dal/reports";
import { reportContext, type SearchParams } from "@/lib/server/report-context";

export const metadata: Metadata = { title: "Звонки" };

const FILTERS: { key: CallFilter; label: string }[] = [
  { key: "all", label: "Все" },
  { key: "in", label: "Входящие" },
  { key: "out", label: "Исходящие" },
  { key: "missed", label: "Пропущенные" },
];

function when(iso: string) {
  const { date, time } = toBizParts(new Date(iso));
  return `${formatDayMonth(date)} ${time}`;
}

/** Звонки (как отчёт «Звонки» в amoCRM): по сотрудникам — количество или длительность, ниже — журнал звонков с записями. */
export default async function CallsReportPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin", "manager");
  const ctx = await reportContext(user, searchParams);
  const byTime = ctx.param("by") === "time";
  const f = ctx.param("f");
  const filter: CallFilter = f === "in" || f === "out" || f === "missed" ? f : "all";
  const before = ctx.param("before");
  const [rows, log] = await Promise.all([
    callsReport(user, ctx.period, ctx.scope),
    callsLog(user, ctx.period, ctx.scope, filter, before && !Number.isNaN(Date.parse(before)) ? before : null),
  ]);
  const people = rows.filter((r) => r.id !== null);
  const total = rows.reduce((t, r) => ({ in: t.in + r.in, out: t.out + r.out, missed: t.missed + r.missed, talk: t.talk + r.talk_in + r.talk_out }), { in: 0, out: 0, missed: 0, talk: 0 });
  const href = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams(ctx.qs);
    for (const k of ["by", "f"]) {
      const v = ctx.param(k);
      if (v) q.set(k, v);
    }
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) q.delete(k);
      else q.set(k, v);
    }
    return `?${q.toString()}`;
  };

  return (
    <>
      <ReportHeader title="Звонки" ctx={ctx} isAdmin={user.role === "admin"} />

      <Card>
        <CardHeader
          eyebrow="По сотрудникам"
          title={byTime ? "Время разговоров" : "Количество звонков"}
          actions={
            <div className="flex gap-0.5 rounded-pill border border-rule p-1" role="group" aria-label="Показатель">
              <Link href={href({ by: null })} scroll={false} className={cn("rounded-pill px-3 py-1 text-sm font-medium", !byTime ? "bg-ink text-ink-inverse" : "text-muted hover:text-ink")}>
                По количеству
              </Link>
              <Link href={href({ by: "time" })} scroll={false} className={cn("rounded-pill px-3 py-1 text-sm font-medium", byTime ? "bg-ink text-ink-inverse" : "text-muted hover:text-ink")}>
                По длительности
              </Link>
            </div>
          }
        />
        <div className="p-5">
          {people.length ? (
            <StackedBars
              title={byTime ? "Время разговоров по сотрудникам" : "Звонки по сотрудникам"}
              labels={["Входящие", "Исходящие"]}
              rows={people.map((r) => ({
                key: r.id!,
                label: r.name ?? `Внутренний ${r.ext ?? "?"}`,
                sublabel: byTime ? `входящие ${talkTime(r.talk_in)} · исходящие ${talkTime(r.talk_out)}` : `дозвонились ${count(r.out_answered)} из ${count(r.out)}`,
                a: byTime ? r.talk_in : r.in,
                b: byTime ? r.talk_out : r.out,
                display: byTime ? talkTime(r.talk_in + r.talk_out) : `${count(r.in)} / ${count(r.out)}`,
              }))}
            />
          ) : (
            <EmptyState title="Звонков нет" text="За этот период сотрудники не разговаривали с клиентами." />
          )}
          <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-rule pt-4 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-[11px] uppercase tracking-eyebrow text-subtle">Входящие</dt>
              <dd className="font-display text-lg font-semibold tabular-nums">{count(total.in)}</dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-eyebrow text-subtle">Исходящие</dt>
              <dd className="font-display text-lg font-semibold tabular-nums">{count(total.out)}</dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-eyebrow text-subtle">Пропущенные</dt>
              <dd className={cn("font-display text-lg font-semibold tabular-nums", total.missed > 0 && "text-danger")}>{count(total.missed)}</dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-eyebrow text-subtle">Разговоры</dt>
              <dd className="font-display text-lg font-semibold tabular-nums">{talkTime(total.talk)}</dd>
            </div>
          </dl>
        </div>
      </Card>

      <Card className="mt-4">
        <CardHeader
          eyebrow="Журнал"
          title="Звонки за период"
          actions={
            <div className="-mr-1 flex gap-0.5 overflow-x-auto rounded-pill border border-rule p-1" role="group" aria-label="Какие звонки">
              {FILTERS.map((x) => (
                <Link
                  key={x.key}
                  href={href({ f: x.key === "all" ? null : x.key, before: null })}
                  scroll={false}
                  className={cn("shrink-0 rounded-pill px-3 py-1 text-sm font-medium", x.key === filter ? "bg-ink text-ink-inverse" : "text-muted hover:text-ink")}
                >
                  {x.label}
                </Link>
              ))}
            </div>
          }
        />
        {log.items.length === 0 ? (
          <EmptyState title="Звонков нет" />
        ) : (
          <ul className="divide-y divide-rule">
            {log.items.map((c) => {
              const client = c.clientName || (c.clientPhone ? formatPhone(c.clientPhone) : "Скрытый номер");
              const who = c.employeeName ?? (c.employeeExt ? `внутр. ${c.employeeExt}` : "—");
              return (
                <li key={c.id} className="grid grid-cols-1 gap-x-4 gap-y-1 px-5 py-3 text-sm md:grid-cols-[110px_minmax(0,1fr)_minmax(0,220px)_auto]">
                  <span className="tabular-nums text-muted">{when(c.startedAt)}</span>
                  <span className="min-w-0">
                    <span className="font-medium">
                      {c.direction === "in" ? (c.employeeId || c.employeeExt ? `${client} → ${who}` : client) : `${who} → ${client}`}
                    </span>
                    {c.dealNumber ? (
                      <Link href={`/deals/${c.dealNumber}`} className="ml-2 whitespace-nowrap text-accent hover:underline">
                        {formatDealNumber(c.dealNumber)}
                      </Link>
                    ) : null}
                  </span>
                  <span className={cn(callFailed(c) ? "text-danger" : "text-muted")}>
                    {c.direction === "in" ? "Входящий" : "Исходящий"} · {callResultShort(c)}
                  </span>
                  <span className="md:text-right">
                    {c.recording === "stored" ? <RecordingPlayer callId={c.id} seconds={c.talkSeconds} /> : <span className="tabular-nums text-subtle">{c.result === "answered" ? formatDuration(c.talkSeconds) : ""}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {log.hasMore ? (
          <div className="border-t border-rule p-3 text-center">
            <Link href={href({ before: log.items[log.items.length - 1]!.startedAt })} className="text-sm font-semibold text-accent hover:underline">
              Показать раньше →
            </Link>
          </div>
        ) : null}
      </Card>
    </>
  );
}
