import { addDays, bizToday, formatDayMonth, toBizParts } from "./dates";

export type TaskSignalKind = "none" | "overdue" | "today" | "tomorrow" | "later";
export type TaskSignal = { kind: TaskSignalKind; label: string; title: string };

/**
 * Метка задач на карточке доски: по открытой сделке сразу видно, запланирован ли следующий шаг.
 * Красная заливка «Просрочено», зелёная «Задача сегодня ЧЧ:ММ»; задача завтра и позже — пустой кружок (срок в подсказке
 * или по галочке «Даты задач»), чтобы не пестрело и дальний срок не казался близким; «Нет задач» — оранжевая точка.
 * Время — по Алматы.
 */
export function taskSignal(nextTaskAt: string | null, openTasks: number, now: Date = new Date()): TaskSignal {
  if (!nextTaskAt || openTasks <= 0) return { kind: "none", label: "Нет задач", title: "Нет задач — поставьте следующий шаг" };
  const more = openTasks > 1 ? ` +${openTasks - 1}` : "";
  const total = `Открытых задач: ${openTasks}`;
  const { date, time } = toBizParts(new Date(nextTaskAt));
  const today = bizToday(now);
  if (Date.parse(nextTaskAt) < now.getTime()) {
    return { kind: "overdue", label: `Просрочено${more}`, title: `Задача просрочена: срок был ${formatDayMonth(date)} в ${time}. ${total}` };
  }
  if (date === today) return { kind: "today", label: `Задача сегодня ${time}${more}`, title: total };
  if (date === addDays(today, 1)) return { kind: "tomorrow", label: `Задача завтра ${time}${more}`, title: total };
  return { kind: "later", label: `Задача ${formatDayMonth(date)}${more}`, title: `Задача ${formatDayMonth(date)} в ${time}. ${total}` };
}
