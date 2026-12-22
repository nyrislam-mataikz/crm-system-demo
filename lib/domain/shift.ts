import { bizToday, toBizParts } from "./dates";

// Смена (с 21.11 снова кнопка «Начать смену», вместо графика): «на смене» — смену начали сегодня (по Алматы) и не
// закончили. В полночь смена кончается сама, утром менеджер нажимает «Начать смену» заново. Новые заявки по кругу
// раздаются только тем, кто на смене (то же правило — app.on_shift в базе).
// Начал позже начала рабочего дня (9:01 при начале в 9:00) — опоздал: в этот день ему достаётся только часть заявок
// (settings.late_lead_share, по умолчанию 50%), а ночная очередь ждёт опоздавших до 9:30.

/** Строка смены за день (public.shift_days). */
export type ShiftDayRow = { day: string; startedAt: string; late: boolean; endedAt: string | null };
/** since — во сколько начал смену сегодня («09:02»); ended — сегодня уже закончил. */
export type ShiftState = { onShift: boolean; since: string | null; late: boolean; ended: boolean };

export function shiftState(row: ShiftDayRow | null, now: Date = new Date()): ShiftState {
  if (!row || row.day !== bizToday(now)) return { onShift: false, since: null, late: false, ended: false };
  const since = toBizParts(new Date(row.startedAt)).time;
  return { onShift: row.endedAt === null, since, late: row.late, ended: row.endedAt !== null };
}

/** «09:00» → «9:00». */
export function shortTime(t: string): string {
  return t.replace(/^0(\d)/, "$1");
}

/** Опоздал ли, если начать смену сейчас: рабочий день и позже начала дня (минуты; 9:00:59 — ещё вовремя). */
export function wouldBeLate(now: Date, workStart: string, workDays: readonly number[]): boolean {
  const { date, time } = toBizParts(now);
  const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
  return workDays.includes(wd === 0 ? 7 : wd) && time.slice(0, 5) > workStart.slice(0, 5);
}
