import type { Metadata } from "next";
import Link from "next/link";
import { SOURCE_LABEL } from "@/components/deals/bits";
import { BarList } from "@/components/reports/bar-list";
import { PeriodFilter } from "@/components/reports/period-filter";
import { StatList } from "@/components/reports/stat-list";
import { StatTile } from "@/components/reports/stat-tile";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { plural } from "@/lib/domain/dates";
import { count, money, moneyShort, sourceLabel, talkTime } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { desktopReport } from "@/lib/server/dal/reports";
import { reportContext, type SearchParams } from "@/lib/server/report-context";

export const metadata: Metadata = { title: "Рабочий стол" };

/**
 * Рабочий стол (как в amoCRM): задачи, сделки, источники, менеджеры, замеры, звонки и переписка за период.
 * Менеджер видит свои цифры, руководитель — всех или выбранного сотрудника.
 */
export default async function DesktopPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin", "manager");
  const ctx = await reportContext(user, searchParams);
  const r = await desktopReport(user, ctx.period, ctx.scope);
  const all = ctx.scope.mode === "all";

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-4">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Рабочий стол</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display sm:text-3xl">{ctx.scopeLabel === "Мои" ? "Мои показатели" : ctx.scopeLabel}</h1>
      </div>
      <PeriodFilter
        period={{ key: ctx.period.key, fromDate: ctx.period.fromDate, toDate: ctx.period.toDate, label: ctx.period.label }}
        scope={ctx.scope}
        staff={ctx.staff}
        canChooseScope={user.role === "admin"}
      />

      <h2 className="sr-only">Задачи</h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          title="Просроченные задачи"
          value={count(r.tasks.overdue)}
          tone={r.tasks.overdue > 0 ? "danger" : "default"}
          sub={<span>{count(r.tasks.overdue_in_period)} со сроком в этом периоде</span>}
          href="/tasks"
        />
        <StatTile title="Выполненные задачи" value={count(r.tasks.done_in_period)} tone="success" sub="за период" href="/tasks" />
        <StatTile title="Задачи к выполнению" value={count(r.tasks.open)} sub={<span>+{count(r.tasks.created_in_period)} создано за период</span>} href="/tasks" />
        <StatTile title="Сделки без задач" value={count(r.deals.without_tasks)} tone={r.deals.without_tasks > 0 ? "warning" : "default"} sub={money(r.deals.without_tasks_sum)} href="/deals" />
      </div>

      <h2 className="sr-only">Сделки и деньги</h2>
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile title="Новые сделки" value={count(r.deals.new)} sub={money(r.deals.new_sum)} />
        <StatTile title="Успешные" value={count(r.deals.won)} tone="success" sub={money(r.deals.won_sum)} />
        <StatTile title="Отказы" value={count(r.deals.lost)} tone={r.deals.lost > 0 ? "danger" : "default"} sub="за период" />
        <StatTile
          title="Поступления"
          value={<span title={money(r.payments.net)}>{moneyShort(r.payments.net)}</span>}
          sub={`${count(r.payments.prepayments)} ${plural(r.payments.prepayments, "предоплата", "предоплаты", "предоплат")}`}
        />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader eyebrow="За период" title="Источники сделок" />
          <div className="p-5">
            {r.sources.length ? (
              <BarList
                label="Новые сделки по источникам"
                items={r.sources.map((s) => ({
                  key: `${s.source}-${s.channel ?? ""}`,
                  label: sourceLabel(SOURCE_LABEL[s.source] ?? s.source, s.channel),
                  value: s.count,
                  display: count(s.count),
                  secondary: s.sum ? money(s.sum) : undefined,
                }))}
              />
            ) : (
              <EmptyState title="Новых сделок нет" text="За этот период сделки не появлялись." />
            )}
          </div>
        </Card>
        <Card>
          <CardHeader
            eyebrow="В работе"
            title={all ? "Сделки по менеджерам" : "Мои сделки"}
            actions={all && r.deals.unassigned > 0 ? <Link href="/deals" className="text-sm font-semibold text-accent hover:underline">Неразобранных: {count(r.deals.unassigned)}</Link> : null}
          />
          <div className="p-5">
            {r.managers.length ? (
              <BarList
                label="Открытые сделки по ответственным"
                items={r.managers.map((m) => ({
                  key: m.id ?? "none",
                  label: m.name ?? "Без ответственного",
                  value: m.open,
                  display: `${count(m.open)} · ${moneyShort(m.open_sum)}`,
                  secondary: m.new ? `+${count(m.new)} ${plural(m.new, "новая", "новые", "новых")} за период` : undefined,
                }))}
              />
            ) : (
              <EmptyState title="Открытых сделок нет" />
            )}
          </div>
        </Card>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
        <StatList
          title="Замеры"
          rows={[
            { label: "Ждут назначения", value: count(r.measurements.pending), tone: r.measurements.pending > 0 ? "warning" : "default" },
            { label: "Назначены", value: count(r.measurements.scheduled) },
            { label: "Просрочены", value: count(r.measurements.overdue), tone: r.measurements.overdue > 0 ? "danger" : "default" },
            { label: "Выполнено за период", value: count(r.measurements.done_in_period), tone: "success" },
          ]}
        />
        <StatList
          title="Звонки за период"
          rows={[
            { label: "Входящие (с ответом)", value: count(r.calls.incoming) },
            { label: "Пропущенные", value: count(r.calls.missed), tone: r.calls.missed > 0 ? "danger" : "default" },
            { label: "Исходящие", value: `${count(r.calls.outgoing_answered)} / ${count(r.calls.outgoing)}`, hint: "Дозвонились / всего" },
            { label: "Время разговоров", value: talkTime(r.calls.talk_seconds) },
          ]}
          footer={
            <Link href={`/analytics/calls?${ctx.qs}`} className="font-semibold text-accent hover:underline">
              Все звонки →
            </Link>
          }
        />
        <StatList
          title="Переписка"
          rows={[
            { label: "Ждут ответа сейчас", value: count(r.chats.awaiting), tone: r.chats.awaiting > 0 ? "warning" : "default" },
            { label: "Входящих сообщений", value: count(r.chats.incoming) },
            { label: "Отправлено из CRM", value: count(r.chats.sent) },
          ]}
          footer={
            <Link href="/inbox" className="font-semibold text-accent hover:underline">
              Открыть чаты →
            </Link>
          }
        />
      </div>
    </div>
  );
}
