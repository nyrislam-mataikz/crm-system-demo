import { addDays, bizToday, bizWallTimeToUtc } from "./dates";

/**
 * Фильтр сделок по задачам (как в amoCRM): по сроку ближайшей открытой задачи сделки.
 * Варианты не пересекаются с цветами меток на карточке: красная — просрочена, зелёная — сегодня,
 * салатовая — завтра, оранжевая точка — нет задач. «Неделя» и «Месяц» — всё, что впереди в этом окне (вместе с сегодня).
 */
export const TASK_FILTERS = ["overdue", "today", "tomorrow", "week", "month", "none"] as const;
export type TaskFilter = (typeof TASK_FILTERS)[number];
/** Фильтр одной колонки доски: свой отбор по задачам или «all» — показать в колонке все сделки, даже если на доске стоит общий фильтр. */
export type ColumnTaskFilter = TaskFilter | "all";

export const TASK_FILTER_LABEL: Record<TaskFilter, string> = {
  overdue: "Просроченные",
  today: "Сегодня",
  tomorrow: "Завтра",
  week: "Неделя",
  month: "Месяц",
  none: "Без задач",
};

export const TASK_FILTER_HINT: Record<TaskFilter, string> = {
  overdue: "Срок ближайшей задачи уже прошёл",
  today: "Ближайшая задача — сегодня, срок ещё не прошёл",
  tomorrow: "Ближайшая задача — завтра",
  week: "Ближайшая задача — в ближайшие 7 дней, включая сегодня",
  month: "Ближайшая задача — в ближайшие 30 дней, включая сегодня",
  none: "У сделки нет открытых задач",
};

export function parseTaskFilter(v: unknown): TaskFilter | undefined {
  return TASK_FILTERS.find((f) => f === v);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_COLUMN_FILTERS = 40;

/** Фильтры колонок из адреса: `cf=<id этапа>.<фильтр>` (повторяется). Мусор отбрасывается. */
export function parseColumnFilters(values: readonly string[]): Record<string, ColumnTaskFilter> {
  const out: Record<string, ColumnTaskFilter> = {};
  for (const raw of values.slice(0, MAX_COLUMN_FILTERS)) {
    const dot = raw.lastIndexOf(".");
    if (dot < 0) continue;
    const stageId = raw.slice(0, dot);
    const f = raw.slice(dot + 1);
    if (!UUID.test(stageId)) continue;
    const parsed: ColumnTaskFilter | undefined = f === "all" ? "all" : parseTaskFilter(f);
    if (parsed) out[stageId] = parsed;
  }
  return out;
}

export function serializeColumnFilters(filters: Record<string, ColumnTaskFilter>): string[] {
  return Object.entries(filters)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, f]) => `${id}.${f}`);
}

/** Какой отбор действует в колонке: свой фильтр колонки важнее общего; «all» — без отбора. */
export function effectiveTaskFilter(global: TaskFilter | undefined, column: ColumnTaskFilter | undefined): TaskFilter | undefined {
  if (column === "all") return undefined;
  return column ?? global;
}

/**
 * Условия на представление deal_board_items (колонка next_task_at — срок ближайшей открытой задачи)
 * в виде [колонка, оператор PostgREST, значение]. Границы дней — по Алматы.
 */
export function taskFilterConditions(f: TaskFilter, now: Date = new Date()): [string, "lt" | "gte" | "is", string][] {
  const today = bizToday(now);
  const dayStart = (n: number) => bizWallTimeToUtc(addDays(today, n), "00:00").toISOString();
  const nowIso = now.toISOString();
  switch (f) {
    case "overdue":
      return [["next_task_at", "lt", nowIso]];
    case "today":
      return [
        ["next_task_at", "gte", nowIso],
        ["next_task_at", "lt", dayStart(1)],
      ];
    case "tomorrow":
      return [
        ["next_task_at", "gte", dayStart(1)],
        ["next_task_at", "lt", dayStart(2)],
      ];
    case "week":
      return [
        ["next_task_at", "gte", nowIso],
        ["next_task_at", "lt", dayStart(7)],
      ];
    case "month":
      return [
        ["next_task_at", "gte", nowIso],
        ["next_task_at", "lt", dayStart(30)],
      ];
    case "none":
      return [["next_task_at", "is", "null"]];
  }
}
