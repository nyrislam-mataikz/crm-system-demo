import { diffDays, dueState, formatDayMonth, plural, toBizParts, type IsoDate } from "./dates";

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger";
export type MeasurementBadge = { tone: BadgeTone; label: string } | null;

export type MeasurementLike = {
  status: "pending" | "scheduled" | "done" | "cancelled";
  dueOn: IsoDate | null;
  start: string | null; // ISO момент визита
  durationMin?: number;
};

/** Если визит прошёл больше чем на 3 часа, а «Выполнен» не отмечен — серый бейдж «не отмечен». */
const NOT_MARKED_AFTER_MS = 3 * 3600_000;

/**
 * Метка замера на карточке сделки:
 * красная «Замер просрочен Nд», оранжевая «Замер до ДД.ММ» / «сегодня последний день»,
 * синяя «Замер ДД.ММ ЧЧ:ММ», серая «Замер не отмечен».
 */
export function measurementBadge(m: MeasurementLike | null, today: IsoDate, now: Date = new Date()): MeasurementBadge {
  if (!m) return null;
  if (m.status === "done") return { tone: "success", label: "Замер выполнен" };
  if (m.status === "cancelled") return null;

  if (m.status === "pending") {
    if (!m.dueOn) return { tone: "neutral", label: "Замер не назначен" };
    const state = dueState(m.dueOn, today);
    if (state === "overdue") {
      const n = -diffDays(today, m.dueOn);
      return { tone: "danger", label: `Замер просрочен на ${n} ${plural(n, "день", "дня", "дней")}` };
    }
    if (state === "today") return { tone: "warning", label: "Замер: сегодня последний день" };
    return { tone: "warning", label: `Замер до ${formatDayMonth(m.dueOn)}` };
  }

  // scheduled
  if (!m.start) return { tone: "accent", label: "Замер назначен" };
  const startMs = Date.parse(m.start);
  const endMs = startMs + (m.durationMin ?? 60) * 60_000;
  if (now.getTime() > endMs + NOT_MARKED_AFTER_MS) return { tone: "neutral", label: "Замер не отмечен" };
  const { date, time } = toBizParts(new Date(startMs));
  const late = m.dueOn !== null && date > m.dueOn;
  return { tone: late ? "danger" : "accent", label: `Замер ${formatDayMonth(date)} ${time}${late ? " (позже срока)" : ""}` };
}
