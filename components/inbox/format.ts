import { bizToday, addDays, formatDateRu, formatDayMonth, toBizParts } from "@/lib/domain/dates";
import { formatPhone } from "@/lib/domain/phone";

// Подписи для переписки. Время — по Алматы, как во всей CRM.

export function timeOf(iso: string): string {
  return toBizParts(new Date(iso)).time;
}

/** «Сегодня», «Вчера», «21.10.2026». */
export function dayLabel(iso: string, now = new Date()): string {
  const day = toBizParts(new Date(iso)).date;
  const today = bizToday(now);
  if (day === today) return "Сегодня";
  if (day === addDays(today, -1)) return "Вчера";
  return formatDateRu(day);
}

/** В списке чатов: сегодня — время, иначе дата. */
export function shortWhen(iso: string, now = new Date()): string {
  const { date, time } = toBizParts(new Date(iso));
  if (date === bizToday(now)) return time;
  if (date === addDays(bizToday(now), -1)) return "вчера";
  return formatDayMonth(date);
}

/** «ждёт 12 мин», «ждёт 3 ч», «ждёт 2 дн». */
export function waitingLabel(sinceIso: string, now = Date.now()): string {
  const min = Math.max(0, Math.floor((now - Date.parse(sinceIso)) / 60000));
  if (min < 1) return "ждёт меньше минуты";
  if (min < 60) return `ждёт ${min} мин`;
  const h = Math.floor(min / 60);
  if (h < 48) return `ждёт ${h} ч`;
  return `ждёт ${Math.floor(h / 24)} дн`;
}

export function displayName(t: { contactName: string; messengerName: string | null; contactPhone: string | null; contactUsername: string | null }): string {
  return t.contactName || t.messengerName || (t.contactPhone ? formatPhone(t.contactPhone) : "") || (t.contactUsername ? `@${t.contactUsername}` : "") || "Клиент";
}

export function initials(name: string): string {
  const letters = name
    .replace(/[^\p{L}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase());
  return letters.join("") || "•";
}

export function fileSize(bytes: number | null): string {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} МБ`;
}

export type TextPart = { kind: "text"; value: string } | { kind: "link"; value: string };

const URL_RE = /\bhttps?:\/\/[^\s<>"']{2,2000}/gi;

/** Ссылки в тексте клиента — кликабельные, только http(s). */
export function linkify(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    let url = m[0];
    // знаки препинания в конце — не часть ссылки
    while (/[.,!?:;)\]]$/.test(url)) url = url.slice(0, -1);
    const start = m.index ?? 0;
    if (start > last) parts.push({ kind: "text", value: text.slice(last, start) });
    parts.push({ kind: "link", value: url });
    last = start + url.length;
  }
  if (last < text.length) parts.push({ kind: "text", value: text.slice(last) });
  return parts;
}
