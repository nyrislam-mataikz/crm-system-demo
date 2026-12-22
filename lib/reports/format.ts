import { formatMoney } from "@/lib/domain/money";

// Подписи цифр в отчётах: суммы в тенге, количества с пробелами по тысячам, доли в процентах.

/** Сумма из отчёта (число из базы) → «1 250 000 ₸». */
export function money(n: number): string {
  return formatMoney(Number.isFinite(n) ? n.toFixed(2) : "0") || "0 ₸";
}

const oneDecimal = (v: number) => v.toFixed(1).replace(/\.0$/, "").replace(".", ",");

/** Сумма коротко для подписей на графике: «1,3 млн ₸», «6 млн ₸», «850 тыс ₸». */
export function moneyShort(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${oneDecimal(n / 1_000_000_000)} млрд ₸`;
  if (abs >= 1_000_000) return `${oneDecimal(n / 1_000_000)} млн ₸`;
  if (abs >= 10_000) return `${Math.round(n / 1000)} тыс ₸`;
  return money(n);
}

export function count(n: number): string {
  return Math.round(n).toLocaleString("ru-RU").replace(/ /g, " ");
}

/** Доля в процентах без дробей; меньше 1% — «<1%». */
export function pct(part: number, total: number): string {
  if (!total) return "0%";
  const v = (part / total) * 100;
  if (v > 0 && v < 1) return "<1%";
  return `${Math.round(v)}%`;
}

/** Длительность разговоров: «3 ч 12 мин», «45 мин», «40 сек». */
export function talkTime(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} сек`;
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  return `${h} ч ${m % 60} мин`;
}

/** Источник сделки для отчётов: «Звонок», «WhatsApp · Новый номер»; название канала с тем же мессенджером не повторяется. */
export function sourceLabel(sourceName: string, channel: string | null): string {
  if (!channel) return sourceName;
  return channel.toLowerCase().startsWith(sourceName.toLowerCase()) ? channel : `${sourceName} · ${channel}`;
}
