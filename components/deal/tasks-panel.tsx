"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { cancelTaskAction, completeTaskAction, createTaskAction, reopenTaskAction } from "@/app/(crm)/tasks/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { Field, Input, Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { addDays, bizToday, formatDayMonth, taskDuePresets, toBizParts } from "@/lib/domain/dates";
import { TASK_TITLE_INPUT, TASKS_ANCHOR } from "./leave-without-task-guard";

export type TaskItem = {
  id: string;
  title: string;
  dueAt: string;
  status: "open" | "done" | "cancelled";
  assigneeName: string | null;
  dealNumber?: number | null;
  contactName?: string | null;
  /** поставлена во внутреннем чате — ссылка на чат */
  teamChatId?: string | null;
  version: number;
};

export function dueLabelFor(dueAt: string): { text: string; tone: "danger" | "warning" | "neutral" } {
  const { date, time } = toBizParts(new Date(dueAt));
  const today = bizToday();
  if (Date.parse(dueAt) < Date.now()) return { text: `просрочено · ${formatDayMonth(date)} ${time}`, tone: "danger" };
  if (date === today) return { text: `сегодня ${time}`, tone: "warning" };
  if (date === addDays(today, 1)) return { text: `завтра ${time}`, tone: "neutral" };
  return { text: `${formatDayMonth(date)} ${time}`, tone: "neutral" };
}

export function TaskRow({ task }: { task: TaskItem }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const due = dueLabelFor(task.dueAt);
  const done = task.status !== "open";

  function run(fn: () => Promise<{ ok: true } | { ok: false; message: string }>) {
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) toast.show(r.message, "error");
      else router.refresh();
    });
  }

  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <input
        type="checkbox"
        className="mt-1 size-5 accent-[var(--accent)]"
        checked={task.status === "done"}
        disabled={pending || task.status === "cancelled"}
        aria-label={done ? "Вернуть в работу" : "Отметить выполненной"}
        onChange={() =>
          run(async () => {
            const r = done ? await reopenTaskAction({ taskId: task.id, version: task.version }) : await completeTaskAction({ taskId: task.id, version: task.version });
            return r.ok ? { ok: true } : r;
          })
        }
      />
      <div className="min-w-0 flex-1">
        <div className={`text-sm font-semibold ${done ? "text-subtle line-through" : ""}`}>{task.title}</div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          {!done ? <Badge tone={due.tone}>{due.text}</Badge> : null}
          {task.assigneeName ? <span>{task.assigneeName}</span> : null}
          {task.dealNumber ? (
            <Link className="text-accent hover:underline" href={`/deals/${task.dealNumber}`}>
              № {task.dealNumber}
              {task.contactName ? ` · ${task.contactName}` : ""}
            </Link>
          ) : null}
          {task.teamChatId ? (
            <Link className="text-accent hover:underline" href={`/team?c=${task.teamChatId}`}>
              Из чата
            </Link>
          ) : null}
        </div>
      </div>
      {!done ? (
        <button
          type="button"
          className="text-xs text-subtle hover:text-danger"
          disabled={pending}
          onClick={() => {
            if (!window.confirm("Отменить задачу?")) return;
            run(async () => {
              const r = await cancelTaskAction({ taskId: task.id, version: task.version });
              return r.ok ? { ok: true } : r;
            });
          }}
        >
          Отменить
        </button>
      ) : null}
    </li>
  );
}

export function TasksPanel({
  dealId,
  tasks,
  staff,
  currentUserId,
  canAdd,
  dealOpen = true,
}: {
  dealId: string;
  tasks: TaskItem[];
  staff: { id: string; fullName: string; role: string }[];
  currentUserId: string;
  canAdd: boolean;
  /** у открытой сделки без задачи блок подсвечен оранжевым (как оранжевая точка «Без задач» на доске) */
  dealOpen?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [formKey, setFormKey] = useState(0);
  const dateRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  // время, поставленное кнопкой «Сегодня» (ближайший час): другие кнопки возвращают обычные 10:00, а своё время человека не трогают
  const presetTime = useRef<string | null>(null);
  const open = tasks.filter((t) => t.status === "open");
  const closed = tasks.filter((t) => t.status !== "open").slice(0, 5);
  const missing = dealOpen && open.length === 0;

  return (
    <Card id={TASKS_ANCHOR} className={cn("scroll-mt-20", missing && "border-2 border-task-none-dot bg-warning-soft")}>
      <CardHeader
        eyebrow={
          missing ? (
            <span className="inline-flex items-center gap-1.5 text-warning">
              <span className="size-2 shrink-0 rounded-pill bg-task-none-dot" aria-hidden="true" />
              Задачи
            </span>
          ) : (
            "Задачи"
          )
        }
        title={open.length ? `Задачи (${open.length})` : missing ? <span className="text-warning">Задача не поставлена</span> : "Задачи"}
      />
      {missing ? (
        <p role="status" className="px-5 pt-4 text-sm font-medium text-warning">
          {canAdd ? "Поставьте следующий шаг — например, «перезвонить завтра». Без задачи сделка теряется." : "У сделки нет задачи — следующий шаг ставит ответственный менеджер."}
        </p>
      ) : null}
      {open.length || closed.length ? (
        <ul className="divide-y divide-rule">
          {[...open, ...closed].map((t) => (
            <TaskRow key={t.id} task={t} />
          ))}
        </ul>
      ) : missing ? null : (
        <p className="px-5 pt-4 text-sm text-subtle">Задач нет.</p>
      )}
      {canAdd ? (
        <form
          key={formKey}
          className="grid gap-x-3 border-t border-rule p-4 sm:grid-cols-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            startTransition(async () => {
              const r = await createTaskAction({
                dealId,
                title: String(f.get("title") ?? ""),
                assigneeId: String(f.get("assigneeId") ?? ""),
                dueDate: String(f.get("dueDate") ?? ""),
                dueTime: String(f.get("dueTime") ?? "10:00"),
                kind: "follow_up",
              });
              if (!r.ok) {
                toast.show(r.fieldErrors?.title?.[0] ?? r.message, "error");
                return;
              }
              setFormKey((k) => k + 1);
              router.refresh();
            });
          }}
        >
          <Field label="Новая задача" htmlFor={TASK_TITLE_INPUT} className="sm:col-span-2">
            <Input id={TASK_TITLE_INPUT} name="title" maxLength={200} placeholder="Например: перезвонить, уточнить размеры" required />
          </Field>
          <Field label="Кому" htmlFor="tp-assignee">
            <Select id="tp-assignee" name="assigneeId" defaultValue={currentUserId}>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.fullName}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-[1fr_110px] gap-2">
            <Field label="Когда" htmlFor="tp-date">
              <Input ref={dateRef} id="tp-date" name="dueDate" type="date" defaultValue={addDays(bizToday(), 1)} min={bizToday()} required />
            </Field>
            <Field label="Время" htmlFor="tp-time">
              <Input ref={timeRef} id="tp-time" name="dueTime" type="time" defaultValue="10:00" required />
            </Field>
          </div>
          <div className="-mt-1 mb-3 flex flex-wrap gap-1 sm:col-start-2" role="group" aria-label="Быстрый выбор срока">
            {taskDuePresets().map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => {
                  if (dateRef.current) dateRef.current.value = p.date;
                  const time = timeRef.current;
                  if (!time) return;
                  if (p.time) {
                    time.value = p.time;
                    presetTime.current = p.time;
                  } else if (presetTime.current !== null && time.value === presetTime.current) {
                    time.value = "10:00";
                    presetTime.current = null;
                  }
                }}
                className="rounded-pill border border-rule px-3 py-1 text-xs font-semibold text-muted hover:border-accent hover:text-accent"
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" variant="secondary" loading={pending}>
              Добавить задачу
            </Button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}
