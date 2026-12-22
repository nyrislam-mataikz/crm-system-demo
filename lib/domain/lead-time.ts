import { addDays, bizToday, formatDateRu, formatDayMonth, plural, toBizParts } from "./dates";

/**
 * Когда поступила заявка — для карточки сделки (по Алматы):
 * сегодня — «только что», «6 минут назад», «1 час назад»; вчера — «вчера, 14:30»; раньше — «12.11, 14:30»,
 * в прошлом году — «12.11.2025».
 */
export function leadAge(createdAt: string, now: Date = new Date()): string {
  const at = new Date(createdAt);
  const ms = now.getTime() - at.getTime();
  // часы устройства чуть спешат или отстают — не пишем «через минуту»
  if (ms < 60_000) return "только что";
  const { date, time } = toBizParts(at);
  const today = bizToday(now);
  if (date === today) {
    const min = Math.floor(ms / 60_000);
    if (min < 60) return `${min} ${plural(min, "минуту", "минуты", "минут")} назад`;
    const h = Math.floor(min / 60);
    return `${h} ${plural(h, "час", "часа", "часов")} назад`;
  }
  if (date === addDays(today, -1)) return `вчера, ${time}`;
  if (date.slice(0, 4) === today.slice(0, 4)) return `${formatDayMonth(date)}, ${time}`;
  return formatDateRu(date);
}

/** Полная подпись для подсказки: «Заявка поступила 18.11.2026 в 14:30». */
export function leadAtTitle(createdAt: string): string {
  const { date, time } = toBizParts(new Date(createdAt));
  return `Заявка поступила ${formatDateRu(date)} в ${time}`;
}
