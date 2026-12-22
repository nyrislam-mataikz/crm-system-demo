import { addDays, bizToday, bizWallTimeToUtc, diffDays, formatDateRu, formatDayMonth, isIsoDate, type IsoDate } from "./dates";

// Периоды «Рабочего стола» и «Аналитики» — как в amoCRM: Сегодня, Вчера, Неделя, Месяц, Период.
// Границы дней — по Алматы. Неделя — с понедельника по сегодня, месяц — с 1-го числа по сегодня.

export type PeriodKey = "today" | "yesterday" | "week" | "month" | "custom";
export type Bucket = "day" | "week" | "month";

export type Period = {
  key: PeriodKey;
  fromDate: IsoDate;
  /** Последний день периода (включительно). */
  toDate: IsoDate;
  /** Начало периода — момент (полночь по Алматы) в ISO. */
  from: string;
  /** Конец периода — полночь после последнего дня (не включительно). */
  to: string;
  days: number;
  label: string;
  /** Разбивка графика по умолчанию. */
  bucket: Bucket;
};

export const PERIOD_KEYS: readonly PeriodKey[] = ["today", "yesterday", "week", "month", "custom"];
export const PERIOD_LABEL: Record<PeriodKey, string> = { today: "Сегодня", yesterday: "Вчера", week: "Неделя", month: "Месяц", custom: "Период" };
export const MAX_PERIOD_DAYS = 366;

/** Понедельник недели, в которой лежит дата. */
function mondayOf(date: IsoDate): IsoDate {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 — воскресенье
  return addDays(date, -((weekday + 6) % 7));
}

function bucketFor(days: number): Bucket {
  if (days <= 31) return "day";
  if (days <= 186) return "week";
  return "month";
}

function build(key: PeriodKey, fromDate: IsoDate, toDate: IsoDate, label: string): Period {
  const days = diffDays(fromDate, toDate) + 1;
  return {
    key,
    fromDate,
    toDate,
    from: bizWallTimeToUtc(fromDate, "00:00").toISOString(),
    to: bizWallTimeToUtc(addDays(toDate, 1), "00:00").toISOString(),
    days,
    label,
    bucket: bucketFor(days),
  };
}

function range(fromDate: IsoDate, toDate: IsoDate): string {
  return fromDate === toDate ? formatDateRu(fromDate) : `${formatDayMonth(fromDate)} — ${formatDateRu(toDate)}`;
}

/**
 * Период из параметров адреса (?p=week, ?p=custom&from=2026-10-01&to=2026-10-21). Непонятное — «Неделя».
 * Произвольный период: даты по порядку, не дальше сегодняшнего дня и не длиннее года.
 */
export function resolvePeriod(input: { p?: string | null; from?: string | null; to?: string | null }, now: Date = new Date()): Period {
  const today = bizToday(now);
  switch (input.p) {
    case "today":
      return build("today", today, today, `Сегодня, ${formatDateRu(today)}`);
    case "yesterday": {
      const y = addDays(today, -1);
      return build("yesterday", y, y, `Вчера, ${formatDateRu(y)}`);
    }
    case "month": {
      const first = `${today.slice(0, 8)}01`;
      return build("month", first, today, `Месяц: ${range(first, today)}`);
    }
    case "custom": {
      const from = input.from ?? "";
      const to = input.to ?? "";
      if (isIsoDate(from) && isIsoDate(to) && from <= to && to <= today && diffDays(from, to) + 1 <= MAX_PERIOD_DAYS) {
        return build("custom", from, to, `Период: ${range(from, to)}`);
      }
      break;
    }
  }
  const monday = mondayOf(today);
  return build("week", monday, today, `Неделя: ${range(monday, today)}`);
}

/** Подпись точки графика: день — «21.10», неделя — «с 20.10», месяц — «окт 2026». */
export function bucketLabel(date: IsoDate, bucket: Bucket): string {
  if (bucket === "day") return formatDayMonth(date);
  if (bucket === "week") return `с ${formatDayMonth(date)}`;
  const months = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  return `${months[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
}
