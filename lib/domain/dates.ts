// Бизнес-даты DEMO считаются по Алматы. Не по часовому поясу сервера (UTC) и не по поясу устройства.
// Казахстан с 01.03.2024 живёт по UTC+5; смещение берём из tzdata через Intl (тест-страж проверяет +05:00).

export const BIZ_TZ = "Asia/Almaty";

/** Дата без времени в формате YYYY-MM-DD. */
export type IsoDate = string;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function partsInZone(instant: Date, timeZone: string): Parts {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(fmt.formatToParts(instant).find((p) => p.type === type)?.value ?? NaN);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

const pad = (n: number, len = 2) => String(n).padStart(len, "0");

/** Смещение пояса относительно UTC в минутах для заданного момента (Алматы: +300). */
export function tzOffsetMinutes(instant: Date, timeZone: string = BIZ_TZ): number {
  const p = partsInZone(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const truncated = Math.floor(instant.getTime() / 1000) * 1000;
  return Math.round((asUtc - truncated) / 60000);
}

/** Сегодняшняя дата по Алматы. */
export function bizToday(now: Date = new Date()): IsoDate {
  const p = partsInZone(now, BIZ_TZ);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Дата и время по Алматы для момента: { date: 'YYYY-MM-DD', time: 'HH:MM' }. */
export function toBizParts(instant: Date): { date: IsoDate; time: string } {
  const p = partsInZone(instant, BIZ_TZ);
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` };
}

/** Календарная арифметика над датой без времени. */
export function addDays(date: IsoDate, days: number): IsoDate {
  if (!isIsoDate(date)) throw new Error("invalid_date");
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Тот же день через N месяцев; если такого дня нет (31.01 → февраль) — последний день месяца. */
export function addMonths(date: IsoDate, months: number): IsoDate {
  if (!isIsoDate(date)) throw new Error("invalid_date");
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, lastDay));
  return first.toISOString().slice(0, 10);
}

/** Быстрый выбор срока задачи (как в amoCRM). «Сегодня» — на ближайший целый час, чтобы задача не родилась просроченной. */
export function taskDuePresets(now: Date = new Date()): { key: string; label: string; date: IsoDate; time?: string }[] {
  const today = bizToday(now);
  const nextHour = Number(toBizParts(now).time.slice(0, 2)) + 1;
  return [
    { key: "today", label: "Сегодня", date: today, time: nextHour <= 23 ? `${pad(nextHour)}:00` : "23:59" },
    { key: "tomorrow", label: "Завтра", date: addDays(today, 1) },
    { key: "week", label: "Через неделю", date: addDays(today, 7) },
    { key: "month", label: "Через месяц", date: addMonths(today, 1) },
  ];
}

/** Разница в днях (b − a) между датами без времени. */
export function diffDays(a: IsoDate, b: IsoDate): number {
  if (!isIsoDate(a) || !isIsoDate(b)) throw new Error("invalid_date");
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * «Настенное» время Алматы → момент UTC. Пример: 2026-10-24 11:00 (Алматы) → 2026-10-24T06:00:00Z.
 * Двухшаговое уточнение смещения — на случай, если в поясе когда-нибудь появится переход.
 */
export function bizWallTimeToUtc(date: IsoDate, time: string): Date {
  if (!isIsoDate(date)) throw new Error("invalid_date");
  const m = TIME_RE.exec(time);
  if (!m) throw new Error("invalid_time");
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const wallAsUtc = Date.UTC(y, mo - 1, d, Number(m[1]), Number(m[2]));
  let guess = new Date(wallAsUtc - tzOffsetMinutes(new Date(wallAsUtc)) * 60000);
  guess = new Date(wallAsUtc - tzOffsetMinutes(guess) * 60000);
  return guess;
}

/** Срок замера: дата оплаты + N календарных дней (включительно до конца этого дня по Алматы). */
export function measurementDueOn(paidOn: IsoDate, slaDays: number): IsoDate {
  if (!Number.isInteger(slaDays) || slaDays < 1 || slaDays > 30) throw new Error("invalid_sla_days");
  return addDays(paidOn, slaDays);
}

export type DueState = "overdue" | "today" | "tomorrow" | "later";

export function dueState(dueOn: IsoDate, today: IsoDate): DueState {
  const left = diffDays(today, dueOn);
  if (left < 0) return "overdue";
  if (left === 0) return "today";
  if (left === 1) return "tomorrow";
  return "later";
}

export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 10;
  const b = Math.abs(n) % 100;
  if (a === 1 && b !== 11) return one;
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
  return many;
}

/** «24.10» из 'YYYY-MM-DD'. */
export function formatDayMonth(date: IsoDate): string {
  if (!isIsoDate(date)) return "";
  const [, m, d] = date.split("-");
  return `${d}.${m}`;
}

/** «24.10.2026» из 'YYYY-MM-DD'. */
export function formatDateRu(date: IsoDate): string {
  if (!isIsoDate(date)) return "";
  const [y, m, d] = date.split("-");
  return `${d}.${m}.${y}`;
}

/** Подпись срока: «до 24.10 включительно», «сегодня последний день», «просрочено на 2 дня». */
export function dueLabel(dueOn: IsoDate, today: IsoDate): string {
  const left = diffDays(today, dueOn);
  if (left < 0) {
    const n = -left;
    return `просрочено на ${n} ${plural(n, "день", "дня", "дней")}`;
  }
  if (left === 0) return "сегодня последний день";
  return `до ${formatDayMonth(dueOn)} включительно`;
}
