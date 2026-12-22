// Ограничения мессенджеров при отправке через Wazzup (из документации Wazzup API v3).
// Проверяем до отправки: понятная подсказка менеджеру лучше, чем отказ Wazzup после нажатия «Отправить».

import { formatPhone } from "@/lib/domain/phone";
import { MB } from "./media-types";

/** Файл из CRM — только ссылкой, Wazzup принимает до 10 МБ. */
export const OUTBOUND_FILE_MAX_BYTES = 10 * MB;

/** Наибольшая длина текста (в UTF-16, как считает Wazzup). transport wapi — WhatsApp Business API. */
export function chatTextLimit(chatType: string, transport?: string | null): number {
  if (transport === "wapi") return 4096;
  switch (chatType) {
    case "whatsapp":
      return 10_000;
    case "instagram":
    case "avito":
      return 1000;
    default:
      return 4096;
  }
}

/** Какие файлы мессенджер принимает: в Instagram — только фото, в Авито — фото и видео. */
export function allowedOutboundKinds(chatType: string): readonly ("image" | "video" | "audio" | "document")[] {
  if (chatType === "instagram") return ["image"];
  if (chatType === "avito") return ["image", "video"];
  return ["image", "video", "audio", "document"];
}

/** Написать первым можно только в WhatsApp: чат клиента — это его номер. */
export function canWriteFirst(transport: string): boolean {
  return transport === "whatsapp" || transport === "wapi";
}

export const CHAT_TYPE_LABEL: Record<string, string> = {
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  instagram: "Instagram",
  vk: "ВКонтакте",
  avito: "Авито",
  viber: "Viber",
  max: "MAX",
};

export const TRANSPORT_LABEL: Record<string, string> = {
  whatsapp: "WhatsApp",
  wapi: "WhatsApp Business API",
  tgapi: "Telegram",
  telegram: "Telegram-бот",
  instagram: "Instagram",
  vk: "ВКонтакте",
  avito: "Авито",
  viber: "Viber",
  max: "MAX",
  maxbot: "MAX-бот",
};

/** Название нового канала по умолчанию: «WhatsApp +7 700 000 00 01», «Telegram demodoors». Руководитель может переименовать. */
export function defaultChannelLabel(transport: string, plainId: string | null | undefined): string {
  const kind = TRANSPORT_LABEL[transport] ?? transport;
  if (!plainId) return kind;
  const id = /^\d{10,15}$/.test(plainId) ? formatPhone(`+${plainId}`) : plainId;
  return Array.from(`${kind} ${id}`).slice(0, 60).join("");
}
