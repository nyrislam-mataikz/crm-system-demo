import "server-only";

// Структурные логи в JSON: событие, идентификаторы, коды, длительность.
// Никогда не пишем тела запросов, токены, пароли, телефоны, имена клиентов и тексты сообщений.

type Level = "info" | "warn" | "error";
type Fields = Record<string, string | number | boolean | null | undefined>;

const SENSITIVE_KEY = /(pass|token|secret|key|authorization|cookie|phone|email|name|body|text|address)/i;
const PHONE_LIKE = /\+?\d[\d\s()-]{8,}\d/g;

function sanitize(fields: Fields): Fields {
  const out: Fields = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SENSITIVE_KEY.test(k)) {
      out[k] = "[скрыто]";
    } else if (typeof v === "string") {
      out[k] = v.replace(PHONE_LIKE, "[тел]").slice(0, 500);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function write(level: Level, event: string, fields: Fields = {}) {
  const line = JSON.stringify({ level, event, at: new Date().toISOString(), ...sanitize(fields) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const log = {
  info: (event: string, fields?: Fields) => write("info", event, fields),
  warn: (event: string, fields?: Fields) => write("warn", event, fields),
  error: (event: string, fields?: Fields) => write("error", event, fields),
};

/** Безопасное описание ошибки для лога: класс и код, без сообщения целиком (там бывают данные). */
export function errorFields(err: unknown): Fields {
  if (err && typeof err === "object") {
    const e = err as { name?: unknown; code?: unknown; message?: unknown };
    return {
      err_name: typeof e.name === "string" ? e.name : "Error",
      err_code: typeof e.code === "string" || typeof e.code === "number" ? String(e.code) : undefined,
      err_msg: typeof e.message === "string" ? e.message.slice(0, 200) : undefined,
    };
  }
  return { err_name: typeof err };
}
