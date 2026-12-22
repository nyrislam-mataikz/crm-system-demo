import { parsePhoneNumberFromString } from "libphonenumber-js/min";

// Телефоны храним в E.164 (+77011234567). Регион по умолчанию — Казахстан:
// «8 701 123 45 67», «87011234567», «7011234567» и «+7 (701) 123-45-67» дают один и тот же номер.

const E164_RE = /^\+[1-9]\d{7,14}$/;

export function isE164(value: string): boolean {
  return E164_RE.test(value);
}

export function normalizePhone(raw: string, defaultCountry: "KZ" = "KZ"): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 40) return null;
  if (/[^\d\s()+\-.]/.test(trimmed)) return null;
  let digits = trimmed.replace(/[^\d+]/g, "");
  if (digits.indexOf("+") > 0) return null;
  // казахстанский внутренний формат: 8 + 10 цифр
  if (!digits.startsWith("+") && /^8\d{10}$/.test(digits)) digits = `+7${digits.slice(1)}`;
  // 7 + 10 цифр без плюса
  else if (!digits.startsWith("+") && /^7\d{10}$/.test(digits)) digits = `+${digits}`;
  const parsed = parsePhoneNumberFromString(digits, defaultCountry);
  if (!parsed || !parsed.isPossible()) return null;
  const e164 = parsed.number;
  return isE164(e164) ? e164 : null;
}

/** wa_id из WhatsApp — это цифры номера с кодом страны без «+». */
export function waIdToE164(waId: string): string | null {
  if (!/^\d{6,20}$/.test(waId)) return null;
  const e164 = `+${waId}`;
  return isE164(e164) ? e164 : null;
}

/** Для показа: +7 701 123 45 67 (для КЗ), остальные — как есть в международном виде. */
export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return "";
  const kz = /^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/.exec(e164);
  if (kz) return `+7 ${kz[1]} ${kz[2]} ${kz[3]} ${kz[4]}`;
  const parsed = parsePhoneNumberFromString(e164);
  return parsed ? parsed.formatInternational() : e164;
}

/** Только цифры — для поиска по телефону. */
export function phoneDigits(value: string): string {
  return value.replace(/\D/g, "");
}

/** Код страны и номер без кода — для поля ввода «+[код] [номер]». Пусто/непонятно — код 7 (Казахстан). */
export function splitPhone(raw: string | null | undefined): { cc: string; national: string } {
  const value = (raw ?? "").trim();
  if (!value) return { cc: "7", national: "" };
  const e164 = normalizePhone(value);
  if (e164) {
    const parsed = parsePhoneNumberFromString(e164);
    if (parsed) return { cc: parsed.countryCallingCode, national: parsed.nationalNumber };
  }
  return { cc: "7", national: cleanNational("7", value.replace(/\D/g, "")) };
}

/**
 * Цифры номера после кода страны, как их набрал или вставил человек: «8 701…» и «7701…» при коде 7 — без лишней первой
 * цифры, «+код…» — без кода. Не больше 15 цифр вместе с кодом (предел E.164).
 */
export function cleanNational(cc: string, digits: string): string {
  let d = digits.replace(/\D/g, "");
  if (cc === "7" && d.length === 11 && (d.startsWith("8") || d.startsWith("7"))) d = d.slice(1);
  else if (d.length > cc.length && d.startsWith(cc) && d.length - cc.length >= 8 && cc !== "7") d = d.slice(cc.length);
  return d.slice(0, Math.max(0, 15 - cc.length));
}

/** Значение поля для отправки на сервер: «+77011234567»; без номера — пустая строка. */
export function composePhone(cc: string, national: string): string {
  const n = national.replace(/\D/g, "");
  return n ? `+${cc.replace(/\D/g, "") || "7"}${n}` : "";
}

/** Номер без кода — группами для чтения: «701 123 45 67» (код 7), иначе по три цифры. */
export function groupNational(cc: string, national: string): string {
  const d = national.replace(/\D/g, "");
  if (cc === "7") return [d.slice(0, 3), d.slice(3, 6), d.slice(6, 8), d.slice(8, 10)].filter(Boolean).join(" ");
  return d.replace(/(\d{3})(?=\d)/g, "$1 ");
}
