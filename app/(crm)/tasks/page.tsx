import type { Metadata } from "next";
import Link from "next/link";
import { TaskRow } from "@/components/deal/tasks-panel";
import { Card, EmptyState } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { requireRole } from "@/lib/server/auth";
import { listTasks, todayBounds, type TaskDTO } from "@/lib/server/dal/deals";

export const metadata: Metadata = { title: "Задачи" };

function Group({ title, tasks }: { title: string; tasks: TaskDTO[] }) {
  if (!tasks.length) return null;
  return (
    <Card>
      <h2 className="border-b border-rule px-5 py-3 text-sm font-semibold">
        {title} ({tasks.length})
      </h2>
      <ul className="divide-y divide-rule">
        {tasks.map((t) => (
          <TaskRow
            key={t.id}
            task={{ id: t.id, title: t.title, dueAt: t.dueAt, status: t.status, assigneeName: t.assigneeName, dealNumber: t.dealNumber, contactName: t.contactName, teamChatId: t.teamChatId, version: t.version }}
          />
        ))}
      </ul>
    </Card>
  );
}

export default async function TasksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("admin", "manager");
  const scope = (await searchParams).scope === "all" ? "all" : "mine";
  const tasks = await listTasks(user, scope);
  const { start, end } = todayBounds();
  const overdue = tasks.filter((t) => t.dueAt < new Date().toISOString());
  const today = tasks.filter((t) => t.dueAt >= new Date().toISOString() && t.dueAt < end && t.dueAt >= start);
  const later = tasks.filter((t) => t.dueAt >= end);

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Работа</div>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Задачи</h1>
        </div>
        <div className="flex gap-1">
          {(
            [
              ["mine", "Мои"],
              ["all", "Все"],
            ] as const
          ).map(([s, label]) => (
            <Link
              key={s}
              href={s === "mine" ? "/tasks" : "/tasks?scope=all"}
              className={cn("rounded-pill px-3.5 py-1.5 text-sm font-medium", scope === s ? "bg-inverse text-ink-inverse" : "text-muted hover:bg-sunken")}
            >
              {label}
            </Link>
          ))}
        </div>
      </div>
      {tasks.length === 0 ? (
        <Card>
          <EmptyState title="Открытых задач нет" text="Задачи ставятся из карточки сделки или в чате команды." />
        </Card>
      ) : (
        <div className="space-y-4">
          <Group title="Просрочено" tasks={overdue} />
          <Group title="Сегодня" tasks={today} />
          <Group title="Позже" tasks={later} />
        </div>
      )}
    </div>
  );
}
