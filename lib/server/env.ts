import "server-only";
import { z } from "zod";

// Переменные окружения проверяются при первом обращении (а не при импорте — иначе упала бы сборка без env).
// Отсутствующий секрет делает недоступной только свою функцию (fail closed), а не всё приложение.

const secret = (min: number) => z.string().min(min);

const coreSchema = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_PUBLISHABLE_KEY: secret(20),
  SUPABASE_SECRET_KEY: secret(20),
  APP_ORIGIN: z.url(),
  TRUSTED_IP_HEADER: z.string().regex(/^[a-z0-9-]{1,64}$/).default("x-forwarded-for"),
  RATE_LIMIT_HMAC_KEY: secret(32),
});

export type CoreEnv = z.infer<typeof coreSchema>;

let cachedCore: CoreEnv | null = null;

export function coreEnv(): CoreEnv {
  if (cachedCore) return cachedCore;
  const parsed = coreSchema.safeParse(process.env);
  if (!parsed.success) {
    const keys = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    // имена переменных — не секрет; значения в сообщение не попадают
    throw new Error(`env_invalid: ${keys}`);
  }
  cachedCore = parsed.data;
  return cachedCore;
}

/** Необязательные секреты отдельных функций: нет значения — функция отключена. */
/**
 * Публичный адрес хранилища файлов (подписанные ссылки, CSP). На своём сервере база внутренняя
 * (SUPABASE_URL=http://127.0.0.1:8000), а ссылки на файлы ведут на https://files.<домен>.
 * Не задан — совпадает с SUPABASE_URL (локальная разработка).
 */
export function storagePublicOrigin(): string {
  const raw = process.env.SUPABASE_PUBLIC_URL;
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol === "https:" || u.protocol === "http:") return u.origin;
    } catch {
      /* неверный адрес — берём SUPABASE_URL */
    }
  }
  return new URL(coreEnv().SUPABASE_URL).origin;
}

/** Ссылка, выданная хранилищем по внутреннему адресу, → тот же путь на публичном адресе. */
export function toPublicStorageUrl(signedUrl: string): string {
  const u = new URL(signedUrl);
  const pub = new URL(storagePublicOrigin());
  u.protocol = pub.protocol;
  u.hostname = pub.hostname;
  u.port = pub.port; // «host» без порта сохранил бы старый порт (:8000)
  return u.toString();
}

export function optionalSecret(
  name: "CRON_SECRET" | "TELEGRAM_WEBHOOK_SECRET",
  min = 32,
): string | null {
  const value = process.env[name];
  return typeof value === "string" && value.length >= min ? value : null;
}

export const isProd = process.env.NODE_ENV === "production";

// ── ERP (erp.demo-crm.example): тот же сервер и база, отдельный адрес ──

/**
 * Адрес ERP, например https://erp.demo-crm.example (локально — http://erp.localhost:3100). Запросы на этот хост
 * proxy.ts направляет в раздел /erp. Не задан — ERP выключена (fail closed: раздел /erp не открывается).
 */
export function erpOrigin(): string | null {
  const raw = process.env.ERP_ORIGIN ?? "";
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (isProd && u.protocol !== "https:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Хост ERP (с портом, как в заголовке Host) или null. */
export function erpHost(): string | null {
  const origin = erpOrigin();
  return origin ? new URL(origin).host : null;
}

/** Адрес CRM для ссылок «назад в CRM» из ERP. */
export function appOrigin(): string {
  return new URL(coreEnv().APP_ORIGIN).origin;
}

// ── Wazzup (переписка WhatsApp, Telegram, Instagram…) ──

const WAZZUP_API_ORIGIN = "https://api.wazzup24.com";
const LOOPBACK_ORIGIN_RE = /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/;

export type WazzupConfig = {
  /** Ключ API Wazzup; null — интеграция не настроена (отправка и синхронизация каналов недоступны). */
  apiKey: string | null;
  /** Адрес API. В боевой сборке — всегда Wazzup; имитатор возможен только в разработке и только на этом компьютере. */
  apiOrigin: string;
  /** Адрес имитатора (откуда в разработке приходят файлы) или null. */
  mockOrigin: string | null;
  /** Наибольший файл из переписки, который сохраняем (не больше лимита хранилища chat-media). */
  mediaMaxBytes: number;
};

export function wazzupConfig(): WazzupConfig {
  const mock = !isProd && LOOPBACK_ORIGIN_RE.test(process.env.WAZZUP_MOCK_URL ?? "") ? process.env.WAZZUP_MOCK_URL! : null;
  const key = process.env.WAZZUP_API_KEY ?? "";
  const maxBytes = Number(process.env.CHAT_MEDIA_MAX_BYTES ?? 26_214_400);
  return {
    apiKey: /^[A-Za-z0-9._-]{16,256}$/.test(key) ? key : null,
    apiOrigin: mock ?? WAZZUP_API_ORIGIN,
    mockOrigin: mock,
    mediaMaxBytes: Number.isInteger(maxBytes) && maxBytes >= 1_048_576 && maxBytes <= 26_214_400 ? maxBytes : 26_214_400,
  };
}

/**
 * Секрет в адресе вебхука. Подписи у вебхуков Wazzup нет — доказательство, что запрос от Wazzup, только этот секрет
 * (длинный, случайный, сравнение за постоянное время). Нет секрета — вебхук отключён (fail closed).
 */
export function wazzupWebhookToken(): string | null {
  const value = process.env.WAZZUP_WEBHOOK_TOKEN ?? "";
  return /^[A-Za-z0-9_-]{32,128}$/.test(value) ? value : null;
}

/** Секрет в адресе вебхука заявок с сайта (Tilda и калькулятор). Нет секрета — приём заявок с сайта выключен. */
export function siteWebhookToken(): string | null {
  const value = process.env.SITE_WEBHOOK_TOKEN ?? "";
  return /^[A-Za-z0-9_-]{32,128}$/.test(value) ? value : null;
}

export function siteWebhookUrl(token: string): string {
  return `${new URL(coreEnv().APP_ORIGIN).origin}/api/webhooks/site/${token}`;
}

// ── WhatsApp напрямую: мост wa-bridge на этом же сервере ──

export type WaBridgeConfig = { origin: string; secret: string };

/**
 * Секрет общий на обе стороны: CRM ходит в мост с ним в заголовке, мост — в CRM. Адрес моста — только этот сервер
 * (127.0.0.1): CRM забирает по нему файлы из сообщений, в интернет по таким ссылкам она не ходит.
 * Нет секрета — прямое подключение выключено.
 */
export function waBridgeConfig(): WaBridgeConfig | null {
  const secret = process.env.WA_BRIDGE_SECRET ?? "";
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(secret)) return null;
  const raw = process.env.WA_BRIDGE_URL ?? "http://127.0.0.1:3400";
  let origin: string;
  try {
    origin = new URL(raw).origin;
  } catch {
    return null;
  }
  return LOOPBACK_ORIGIN_RE.test(origin) ? { origin, secret } : null;
}

/** Секрет, которым мост подтверждает свои события (Authorization: Bearer). */
export function waWebhookToken(): string | null {
  return waBridgeConfig()?.secret ?? null;
}

// ── Sipuni (телефония) ──

const SIPUNI_API_ORIGIN = "https://sipuni.com";

export type SipuniConfig = {
  /** Номер кабинета Sipuni (с ведущими нулями) и ключ интеграции; null — интеграция не настроена. */
  user: string | null;
  secret: string | null;
  /** Адрес API. В боевой сборке — всегда Sipuni; имитатор возможен только в разработке и только на этом компьютере. */
  apiOrigin: string;
  /** Адрес имитатора (откуда в разработке приходят записи разговоров) или null. */
  mockOrigin: string | null;
};

export function sipuniConfig(): SipuniConfig {
  const mock = !isProd && LOOPBACK_ORIGIN_RE.test(process.env.SIPUNI_MOCK_URL ?? "") ? process.env.SIPUNI_MOCK_URL! : null;
  const user = process.env.SIPUNI_USER ?? "";
  const secret = process.env.SIPUNI_SECRET ?? "";
  // ключ интеграции Sipuni бывает вида «0.abc123…» — с точкой
  const configured = /^\d{4,10}$/.test(user) && /^[A-Za-z0-9._-]{8,128}$/.test(secret);
  return {
    user: configured ? user : null,
    secret: configured ? secret : null,
    apiOrigin: mock ?? SIPUNI_API_ORIGIN,
    mockOrigin: mock,
  };
}

// ── Звонилка в CRM (WebRTC через свой шлюз Asterisk → Sipuni, см. deploy/asterisk) ──

/** Секрет, из которого выводятся пароли браузеров к шлюзу; null — звонилка выключена. */
export function softphoneSecret(): string | null {
  const value = process.env.SOFTPHONE_SECRET ?? "";
  return /^[A-Za-z0-9_-]{32,128}$/.test(value) ? value : null;
}

/**
 * Файл SIP-номеров звонилки, которые руководитель добавляет в «Телефонии» (на сервере — /var/lib/demo/softphone/accounts.json,
 * его применяет к шлюзу служба demo-softphone от root). null — на этом сервере номера из CRM не настраиваются.
 */
export function softphoneLinesFile(): string | null {
  const value = process.env.SOFTPHONE_ACCOUNTS_FILE ?? "";
  return /^\/[A-Za-z0-9._/-]+\.json$/.test(value) && !value.split("/").includes("..") ? value : null;
}

/** Адрес WebSocket шлюза: по умолчанию тот же сайт, путь /sip-ws (nginx пускает туда только с входом в CRM). */
export function softphoneWsUrl(): string {
  const custom = process.env.SOFTPHONE_WS_URL ?? "";
  if (/^wss?:\/\/[a-z0-9.:-]+\/[A-Za-z0-9/_-]*$/i.test(custom) && (custom.startsWith("wss://") || !isProd)) return custom;
  const app = new URL(coreEnv().APP_ORIGIN);
  return `${app.protocol === "https:" ? "wss" : "ws"}://${app.host}/sip-ws`;
}

/** Секрет в адресе вебхука событий АТС (подписи у Sipuni нет). Нет секрета — вебхук отключён. */
export function sipuniWebhookToken(): string | null {
  const value = process.env.SIPUNI_WEBHOOK_TOKEN ?? "";
  return /^[A-Za-z0-9_-]{32,128}$/.test(value) ? value : null;
}

// ── ИИ-помощник: OpenAI (основной) ──

export const OPENAI_DEFAULT_MODEL = "gpt-6-luna";
export const OPENAI_DEFAULT_TRANSCRIBE_MODEL = "gpt-transcribe";
/** Ключ OpenAI: «sk-…» (проектные — «sk-proj-…»). Идёт только в заголовок запроса. */
export const OPENAI_KEY_RE = /^sk-[A-Za-z0-9._-]{20,300}$/;
const MODEL_RE = /^[a-z0-9][a-z0-9._-]{2,60}$/;

export type OpenAiConfig = { apiKey: string; model: string; transcribeModel: string; reasoning: "none" | "low" | "medium" | "high"; apiOrigin: string };

/**
 * OPENAI_API_KEY — только в env сервера. OPENAI_MODEL / OPENAI_TRANSCRIBE_MODEL — свои модели вместо основных;
 * OPENAI_REASONING — «глубина раздумий» (none, low, medium, high; по умолчанию low: дёшево и быстро).
 * Нет ключа — выбирается Gemini (если у него есть ключ), иначе ИИ не отвечает (fail closed).
 */
export function openaiConfig(): OpenAiConfig | null {
  const key = process.env.OPENAI_API_KEY ?? "";
  if (!OPENAI_KEY_RE.test(key)) return null;
  const model = process.env.OPENAI_MODEL ?? "";
  const tr = process.env.OPENAI_TRANSCRIBE_MODEL ?? "";
  const reasoning = process.env.OPENAI_REASONING ?? "";
  // имитатор OpenAI — только в разработке и только на этом компьютере (как имитатор Wazzup)
  const mock = !isProd && LOOPBACK_ORIGIN_RE.test(process.env.OPENAI_MOCK_URL ?? "") ? process.env.OPENAI_MOCK_URL! : null;
  return {
    apiKey: key,
    model: MODEL_RE.test(model) ? model : OPENAI_DEFAULT_MODEL,
    transcribeModel: MODEL_RE.test(tr) ? tr : OPENAI_DEFAULT_TRANSCRIBE_MODEL,
    reasoning: reasoning === "none" || reasoning === "medium" || reasoning === "high" ? reasoning : "low",
    apiOrigin: mock ?? "https://api.openai.com",
  };
}

// ── ИИ-помощник: запасной поставщик Google Gemini (AI Studio) ──

/** Модели по порядку: первая — основная (самая дешёвая из доступных новым ключам), остальные — запасные. */
export const GEMINI_DEFAULT_MODELS = ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-2.5-flash-lite"] as const;

/** Ключ AI Studio: старый вид «AIza…» и новый «AQ.…» (с точкой). Ключ идёт только в заголовок запроса. */
export const GEMINI_KEY_RE = /^[A-Za-z0-9._-]{20,200}$/;

export type GeminiConfig = { apiKey: string; models: string[]; rpm: number; apiOrigin: string };

/**
 * Ключ AI Studio — только в env сервера. Нет ключа — ИИ не отвечает (fail closed), остальная CRM работает.
 * GEMINI_MODEL — своя модель вместо основной; GEMINI_RPM — не больше стольких запросов в минуту (бесплатный тариф).
 */
export function geminiConfig(): GeminiConfig | null {
  const key = process.env.GEMINI_API_KEY ?? "";
  if (!GEMINI_KEY_RE.test(key)) return null;
  const own = process.env.GEMINI_MODEL ?? "";
  const models = /^[a-z0-9][a-z0-9.-]{2,60}$/.test(own) ? [own, ...GEMINI_DEFAULT_MODELS.filter((m) => m !== own)] : [...GEMINI_DEFAULT_MODELS];
  const rpm = Number(process.env.GEMINI_RPM ?? 10);
  // имитатор Gemini — только в разработке и только на этом компьютере (как имитатор Wazzup)
  const mock = !isProd && LOOPBACK_ORIGIN_RE.test(process.env.GEMINI_MOCK_URL ?? "") ? process.env.GEMINI_MOCK_URL! : null;
  return {
    apiKey: key,
    models,
    rpm: Number.isInteger(rpm) && rpm >= 1 && rpm <= 1000 ? rpm : 10,
    apiOrigin: mock ?? "https://generativelanguage.googleapis.com",
  };
}

// ── WhatsApp для менеджеров (wa.demo-crm.example): тот же сервер и база, отдельный адрес ──

/**
 * Адрес раздела WhatsApp, например https://wa.demo-crm.example (локально — http://wa.localhost:3100). Запросы на этот хост
 * proxy.ts направляет в раздел /wa: переписка на весь экран, все чаты компании всем сотрудникам. Не задан — раздел
 * выключен (fail closed: /wa не открывается).
 */
export function waOrigin(): string | null {
  const raw = process.env.WA_ORIGIN ?? "";
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (isProd && u.protocol !== "https:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Хост раздела WhatsApp (с портом, как в заголовке Host) или null. */
export function waHost(): string | null {
  const origin = waOrigin();
  return origin ? new URL(origin).host : null;
}
