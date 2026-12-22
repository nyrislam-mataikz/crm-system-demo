import { wazzupErrorText as legacyErrorText } from "@/lib/wazzup/errors";

// Ошибки моста WhatsApp → понятный менеджеру текст. Технические подробности — только в лог сервера.

export type WaErrorKind = "not_connected" | "bad_contact" | "bad_request" | "file_rejected" | "send_failed" | "timeout" | "error";

export const WA_ERROR_TEXT: Record<WaErrorKind, string> = {
  not_connected: "WhatsApp сейчас не подключён к CRM — сообщение не отправлено. Повторите через пару минут; если не проходит, сообщите руководителю.",
  bad_contact: "Не удалось отправить: этого номера нет в WhatsApp.",
  bad_request: "Не удалось отправить: неверные данные сообщения.",
  file_rejected: "Не удалось отправить файл: проверьте формат и размер (до 10 МБ).",
  send_failed: "WhatsApp не принял сообщение. Попробуйте ещё раз.",
  timeout: "Отправка не подтверждена — проверьте, дошло ли сообщение, и при необходимости повторите.",
  error: "Не удалось отправить сообщение. Попробуйте ещё раз.",
};

export function waErrorKind(code: string | null | undefined, httpStatus?: number): WaErrorKind {
  if (code === "not_connected" || code === "bad_contact" || code === "bad_request" || code === "file_rejected" || code === "send_failed") return code;
  if (httpStatus === 503) return "not_connected";
  return "error";
}

/** Текст под неотправленным сообщением в переписке: по коду ошибки (мост WhatsApp; старые коды — без названия сервиса). */
export function chatErrorText(code: string | null | undefined): string {
  if (code === "channel_off") return "Этот канал отключён. Напишите клиенту в WhatsApp из карточки сделки.";
  if (code === "bridge_unreachable") return WA_ERROR_TEXT.not_connected;
  const kind = waErrorKind(code);
  return kind !== "error" ? WA_ERROR_TEXT[kind] : legacyErrorText(code);
}
