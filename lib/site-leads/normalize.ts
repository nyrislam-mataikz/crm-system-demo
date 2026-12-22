import { createHash } from "node:crypto";
import { normalizePhone } from "@/lib/domain/phone";

// Заявка с сайта: Tilda шлёт форму как есть (поля называются так, как их назвали в конструкторе: Name, Phone, Email…),
// калькулятор сайта — JSON с теми же полями. Имя, телефон и почту ищем по названию поля, остальное — в примечание сделки.
// Cookies посетителя (Tilda присылает их, если включено) не сохраняем.

export type SiteLead = {
  dedupe_key: string;
  name: string;
  phone: string | null;
  email: string | null;
  title: string;
  details: string;
  payload: Record<string, string>;
};

const NAME_KEYS = ["name", "имя", "fio", "фио", "your_name", "client_name"];
const PHONE_KEYS = ["phone", "телефон", "tel", "номер", "номер_телефона", "phone_number", "whatsapp"];
const EMAIL_KEYS = ["email", "e-mail", "почта", "mail"];
const PAGE_KEYS = ["referer", "referrer", "page", "pageurl", "page_url", "url", "source_url"];
const FORM_KEYS = ["formname", "form_name", "form", "formtitle"];
// служебные поля Tilda — не данные клиента
const SKIP_KEYS = new Set(["cookies", "tranid", "formid", "test", "token"]);

const MAX_FIELDS = 40;
const MAX_VALUE = 1000;
const MAX_DETAILS = 8000;

const clean = (v: string, max = MAX_VALUE) =>
  v.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);

function pick(fields: Map<string, { key: string; value: string }>, keys: string[]): string {
  for (const k of keys) {
    const hit = fields.get(k);
    if (hit?.value) return hit.value;
  }
  return "";
}

/** Проверочный запрос Tilda при подключении вебхука («test=test»). */
export function isSiteTestRequest(params: Record<string, string>): boolean {
  return params.test === "test" && Object.keys(params).filter((k) => k.toLowerCase() !== "test").length === 0;
}

/**
 * null — в заявке нет ни телефона, ни почты (связаться не с кем).
 * day — дата получения: без номера заявки Tilda (tranid) одинаковые отправки за день считаются повтором.
 */
export function normalizeSiteLead(params: Record<string, string>, day: string): SiteLead | null {
  const fields = new Map<string, { key: string; value: string }>();
  for (const [rawKey, rawValue] of Object.entries(params)) {
    const key = clean(rawKey, 64);
    const lower = key.toLowerCase();
    if (!key || SKIP_KEYS.has(lower) || fields.size >= MAX_FIELDS) continue;
    const value = clean(rawValue);
    if (value) fields.set(lower, { key, value });
  }

  const rawPhone = pick(fields, PHONE_KEYS);
  const phone = rawPhone ? normalizePhone(rawPhone) : null;
  const emailRaw = pick(fields, EMAIL_KEYS).toLowerCase();
  const email = /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$/.test(emailRaw) ? emailRaw : null;
  if (!phone && !email) return null;

  const name = pick(fields, NAME_KEYS).slice(0, 120);
  const page = pick(fields, PAGE_KEYS);
  const form = pick(fields, FORM_KEYS);

  const lines = ["Заявка с сайта"];
  if (form) lines.push(`Форма: ${form}`);
  if (page) lines.push(`Страница: ${page}`);
  if (rawPhone && !phone) lines.push(`Телефон (не распознан): ${rawPhone}`);
  const shown = new Set([...PAGE_KEYS, ...FORM_KEYS]);
  for (const [lower, { key, value }] of fields) {
    if (shown.has(lower)) continue;
    lines.push(`${key}: ${value}`);
  }

  const payload = Object.fromEntries([...fields.values()].map(({ key, value }) => [key, value]));
  const tranid = clean(params.tranid ?? "", 100);
  const dedupe = tranid
    ? `tilda:${tranid}`
    : `${day}:${JSON.stringify(Object.entries(payload).sort(([a], [b]) => a.localeCompare(b)))}`;

  return {
    dedupe_key: createHash("sha256").update(dedupe).digest("hex"),
    name,
    phone,
    email,
    title: (form ? `Заявка с сайта: ${form}` : "Заявка с сайта").slice(0, 160),
    details: lines.join("\n").slice(0, MAX_DETAILS),
    payload,
  };
}
