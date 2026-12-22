import type { Metadata } from "next";
import Link from "next/link";
import { badgeOf } from "@/components/measurements/view";
import { Badge } from "@/components/ui/badge";
import { Card, EmptyState } from "@/components/ui/card";
import { addDays, bizToday, formatDateRu, plural, toBizParts } from "@/lib/domain/dates";
import { requireRole } from "@/lib/server/auth";
import { listMyVisits, type MeasurementDTO } from "@/lib/server/dal/measurements";

export const metadata: Metadata = { title: "Мои замеры" };

function Visit({ m }: { m: MeasurementDTO }) {
  const badge = badgeOf(m);
  const time = m.scheduledStart ? toBizParts(new Date(m.scheduledStart)).time : null;
  const place = [m.header.address, m.header.city].filter(Boolean).join(", ");
  const doors = m.doors.length;
  return (
    <li>
      <Link href={`/m/${m.id}`} className="block rounded-lg border border-rule bg-raised p-4 active:bg-sunken">
        <div className="flex items-start justify-between gap-3">
          <div className="font-display text-xl font-semibold tabular-nums tracking-display">
            {m.status === "done" && m.doneAt ? formatDateRu(toBizParts(new Date(m.doneAt)).date) : time ?? "—"}
          </div>
          {badge && m.status !== "done" && badge.tone !== "accent" ? <Badge tone={badge.tone}>{badge.label}</Badge> : null}
          {m.status === "done" ? <Badge tone="success">Выполнен</Badge> : null}
        </div>
        <p className="mt-1 text-base font-semibold">{place || "Адрес не указан"}</p>
        <p className="mt-0.5 text-sm text-muted">
          {m.header.customerName ?? "Клиент"}
          {doors ? ` · ${doors} ${plural(doors, "дверь", "двери", "дверей")} в бланке` : ""}
        </p>
      </Link>
    </li>
  );
}

function Group({ title, items }: { title: string; items: MeasurementDTO[] }) {
  if (!items.length) return null;
  return (
    <section>
      <h2 className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">{title}</h2>
      <ul className="space-y-2">
        {items.map((m) => (
          <Visit key={m.id} m={m} />
        ))}
      </ul>
    </section>
  );
}

/** Выезды замерщика: сегодня, завтра, позже; прошедшие без отметки — сверху; выполненные за 2 недели — внизу. */
export default async function MyVisitsPage() {
  const user = await requireRole("measurer", "admin");
  const visits = await listMyVisits(user);
  const today = bizToday();
  const tomorrow = addDays(today, 1);
  const dayOf = (m: MeasurementDTO) => (m.scheduledStart ? toBizParts(new Date(m.scheduledStart)).date : today);
  const scheduled = visits.filter((m) => m.status === "scheduled");
  const done = visits.filter((m) => m.status === "done").sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? ""));

  return (
    <div className="space-y-6">
      <h1 className="font-display text-2xl font-semibold tracking-display">Мои замеры</h1>
      {scheduled.length === 0 ? (
        <Card>
          <EmptyState
            title="Назначенных замеров нет"
            text="Когда менеджер назначит вам замер, он появится здесь — с адресом, временем и телефоном клиента."
            action={
              user.role === "admin" ? (
                <Link href="/measurements" className="text-sm text-accent hover:underline">
                  Все замеры компании →
                </Link>
              ) : undefined
            }
          />
        </Card>
      ) : null}
      <Group title="Не отмечены — отметьте «Замер выполнен»" items={scheduled.filter((m) => dayOf(m) < today)} />
      <Group title="Сегодня" items={scheduled.filter((m) => dayOf(m) === today)} />
      <Group title="Завтра" items={scheduled.filter((m) => dayOf(m) === tomorrow)} />
      {scheduled
        .filter((m) => dayOf(m) > tomorrow)
        .reduce<string[]>((days, m) => (days.includes(dayOf(m)) ? days : [...days, dayOf(m)]), [])
        .map((d) => (
          <Group key={d} title={formatDateRu(d)} items={scheduled.filter((m) => dayOf(m) === d)} />
        ))}
      <Group title="Выполнены за 2 недели" items={done} />
    </div>
  );
}
