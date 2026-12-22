// Коды ошибок старых сообщений (до 06.11.2026 — через Wazzup, отключён) → понятный менеджеру текст без упоминания сервиса.

export type WazzupErrorKind =
  | "bad_contact"
  | "channel_unavailable"
  | "not_paid"
  | "dialog_limit"
  | "write_first_forbidden"
  | "spam"
  | "too_long"
  | "file_rejected"
  | "no_access"
  | "rate_limited"
  | "bad_key"
  | "duplicate"
  | "timeout"
  | "error";

export const WAZZUP_ERROR_TEXT: Record<WazzupErrorKind, string> = {
  bad_contact: "Не удалось отправить: номера нет в WhatsApp или приложение клиента устарело.",
  channel_unavailable: "Канал недоступен — сообщение не отправлено.",
  not_paid: "Канал недоступен — сообщение не отправлено. Сообщите руководителю.",
  dialog_limit: "Канал недоступен — сообщение не отправлено. Сообщите руководителю.",
  write_first_forbidden: "С этого канала нельзя написать клиенту первым.",
  spam: "WhatsApp счёл сообщение спамом и не отправил его.",
  too_long: "Слишком длинное сообщение — сократите текст.",
  file_rejected: "Файл не отправлен: проверьте формат и размер (до 10 МБ).",
  no_access: "Нет доступа к этому чату.",
  rate_limited: "Слишком часто — подождите минуту и повторите.",
  bad_key: "Канал недоступен — сообщение не отправлено. Сообщите руководителю.",
  duplicate: "Такое сообщение только что уже ушло — проверьте переписку.",
  timeout: "Отправка не подтверждена — проверьте, дошло ли сообщение, и при необходимости повторите.",
  error: "Сообщение не отправлено. Попробуйте ещё раз.",
};

export function wazzupErrorKind(code: string | null | undefined, httpStatus?: number): WazzupErrorKind {
  if (httpStatus === 401 || httpStatus === 403) return "bad_key";
  if (httpStatus === 429) return "rate_limited";
  const c = (code ?? "").toUpperCase();
  if (!c) return "error";
  if (c === "BAD_CONTACT") return "bad_contact";
  if (c === "REPEATEDCRMMESSAGEID" || c === "REPEATED_CRM_MESSAGE_ID") return "duplicate";
  if (c === "CHANNEL_NO_MONEY" || c === "BALANCE_IS_EMPTY") return "not_paid";
  if (c === "CHANNEL_LIMIT_EXCEEDED") return "dialog_limit";
  if (c === "MESSAGES_NOT_TEXT_FIRST") return "write_first_forbidden";
  if (c === "MESSAGES_IS_SPAM" || c === "SPAM") return "spam";
  if (c.startsWith("CHANNEL_") || c.startsWith("MESSAGE_CHANNEL_")) return "channel_unavailable";
  if (c.includes("TOO_LONG")) return "too_long";
  if (c.includes("CONTENT") || c.includes("DOWNLOAD") || c.startsWith("MESSAGES_UNSUPPORTED")) return "file_rejected";
  if (c === "CHAT_NO_ACCESS") return "no_access";
  return "error";
}

export function wazzupErrorText(code: string | null | undefined, httpStatus?: number): string {
  return WAZZUP_ERROR_TEXT[wazzupErrorKind(code, httpStatus)];
}
