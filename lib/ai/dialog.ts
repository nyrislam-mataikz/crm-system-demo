// ИИ-помощник в WhatsApp: что из переписки видит модель и когда ИИ отвечает. Чистые функции — без базы и сети.
//
// Правила:
//  • ИИ отвечает на «пачку» сообщений клиента после последнего ответа компании (несколько сообщений подряд — один ответ).
//  • Фото, видео и файлы ИИ не видит и на них не реагирует: если в пачке есть такое — молчит, отвечает менеджер.
//  • Голосовые — по расшифровке; пока расшифровки нет — не отвечает вслепую.
//  • Контекст — только последние сообщения (не вся переписка): по числу, давности и объёму.

export type AiMessage = {
  id: string;
  direction: "in" | "out";
  /** customer — клиент; crm — сотрудник из CRM; app_echo — сотрудник с телефона; ai — ИИ; system — служебное */
  origin: string;
  type: string;
  /** текст (после правки в мессенджере — новый) */
  body: string | null;
  transcript: string | null;
  at: string;
  deleted: boolean;
};

/** Фото, видео, файлы (и стикеры — это фото): ИИ на них не реагирует. */
const MEDIA_TYPES = new Set(["image", "video", "document"]);
/** Служебное и то, что не несёт вопроса (контакт, геолокация, пропущенный звонок, неподдерживаемое) — пропускаем. */
const IGNORED_TYPES = new Set(["system", "missing_call", "vcard", "geo", "unsupported", "unknown", "template"]);

export const CONTEXT_MAX_MESSAGES = 20;
export const CONTEXT_MAX_DAYS = 7;
export const CONTEXT_MAX_CHARS = 8000;
/** Старше этого — не отвечаем (после сбоя или долгого простоя отвечать на давнее — хуже, чем промолчать). */
export const STALE_MS = 60 * 60_000;

export type BurstDecision =
  | { action: "skip"; reason: "no_inbound" | "answered" | "stale" | "media" | "empty" }
  | { action: "transcribe"; audioIds: string[] }
  | { action: "reply"; lastInboundId: string };

function visible(m: AiMessage): boolean {
  return !m.deleted && m.origin !== "system" && !IGNORED_TYPES.has(m.type);
}

function answerable(m: AiMessage): boolean {
  if (m.type === "text") return Boolean(m.body?.trim());
  if (m.type === "audio") return Boolean(m.transcript?.trim());
  return false;
}

/** Нужно ли отвечать и на что. Сообщения — по времени, от старых к новым. */
export function decideBurst(messages: readonly AiMessage[], now: Date = new Date()): BurstDecision {
  const list = messages.filter(visible);
  const last = list.at(-1);
  if (!last) return { action: "skip", reason: "no_inbound" };
  if (last.direction === "out") return { action: "skip", reason: "answered" };
  if (now.getTime() - Date.parse(last.at) > STALE_MS) return { action: "skip", reason: "stale" };

  const burst: AiMessage[] = [];
  for (let i = list.length - 1; i >= 0 && list[i]!.direction === "in"; i--) burst.unshift(list[i]!);
  if (burst.some((m) => MEDIA_TYPES.has(m.type))) return { action: "skip", reason: "media" };

  // расшифровка «» — пробовали, речи не разобрать: больше не пытаемся
  const audioIds = burst.filter((m) => m.type === "audio" && m.transcript === null).map((m) => m.id);
  if (audioIds.length) return { action: "transcribe", audioIds };
  if (!burst.some(answerable)) return { action: "skip", reason: "empty" };
  return { action: "reply", lastInboundId: last.id };
}

export type Turn = { role: "user" | "model"; text: string };

function render(m: AiMessage): string | null {
  if (m.type === "text") return m.body?.trim() || null;
  if (m.type === "audio") return m.transcript?.trim() ? `[голосовое сообщение] ${m.transcript.trim()}` : null;
  return null; // фото, видео, файлы — модель их не видит
}

/**
 * Переписка для модели: последние сообщения (не больше CONTEXT_MAX_MESSAGES, за CONTEXT_MAX_DAYS дней, до CONTEXT_MAX_CHARS
 * символов). Клиент — user; компания (сотрудник или ИИ) — model. Подряд идущие реплики одной стороны склеиваются,
 * первая реплика — всегда клиента.
 */
export function buildTurns(messages: readonly AiMessage[], now: Date = new Date()): Turn[] {
  const since = now.getTime() - CONTEXT_MAX_DAYS * 86_400_000;
  const picked: Turn[] = [];
  let chars = 0;
  const list = messages.filter((m) => visible(m) && Date.parse(m.at) >= since);
  for (let i = list.length - 1; i >= 0 && picked.length < CONTEXT_MAX_MESSAGES; i--) {
    const m = list[i]!;
    const text = render(m);
    if (!text) continue;
    if (chars + text.length > CONTEXT_MAX_CHARS && picked.length) break;
    chars += text.length;
    picked.unshift({ role: m.direction === "in" ? "user" : "model", text: text.slice(0, CONTEXT_MAX_CHARS) });
  }
  const merged: Turn[] = [];
  for (const t of picked) {
    const prev = merged.at(-1);
    if (prev && prev.role === t.role) prev.text = `${prev.text}\n${t.text}`;
    else merged.push({ ...t });
  }
  while (merged[0]?.role === "model") merged.shift();
  return merged;
}

// ── Рабочее время (настройки CRM: дни недели 1–7, начало и конец дня по Алматы) ──

export type WorkHours = { days: readonly number[]; start: string; end: string };

/** Сейчас рабочее время по Алматы? */
export function isWorkTime(now: Date, wh: WorkHours): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Almaty", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday")) + 1;
  const hm = `${get("hour")}:${get("minute")}`;
  return wh.days.includes(day) && hm >= wh.start.slice(0, 5) && hm < wh.end.slice(0, 5);
}

export type Schedule = "always" | "off_hours" | "work_hours";

export function scheduleAllows(schedule: Schedule, now: Date, wh: WorkHours): boolean {
  if (schedule === "always") return true;
  const work = isWorkTime(now, wh);
  return schedule === "work_hours" ? work : !work;
}

/** «Пауза» ИИ в чате: null — отвечает; infinity — выключен; дата — молчит до неё. */
export function isPaused(value: string | null, now: Date = new Date()): boolean {
  if (value === null) return false;
  if (value === "infinity") return true;
  const t = Date.parse(value);
  return Number.isNaN(t) || t > now.getTime();
}
