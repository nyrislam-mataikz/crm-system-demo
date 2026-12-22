import { z } from "zod";
import { UUID_RE } from "@/lib/wazzup/schema";
import { requiredText, text, uuid } from "./common";

// Ввод для действий с перепиской. strictObject: лишние поля — ошибка.

const wazzupId = z.string().regex(UUID_RE).transform((s) => s.toLowerCase());

export const sendChatTextSchema = z.strictObject({
  threadId: uuid,
  clientMsgId: uuid,
  // точный лимит зависит от мессенджера — проверяет сервер при отправке
  text: text(10_000).min(1, "Введите сообщение"),
  replyToExternalId: wazzupId.nullable().optional(),
});

export const chatThreadSchema = z.strictObject({ threadId: uuid });

/** since — какое «ждёт ответа с…» видел менеджер: новое сообщение клиента за это время снимать нельзя. */
export const dismissChatAwaitingSchema = z.strictObject({ threadId: uuid, since: z.iso.datetime({ offset: true }) });

export const applyChatLocationSchema = z.strictObject({ messageId: uuid, dealId: uuid });

export const startChatThreadSchema = z.strictObject({ dealId: uuid, channelId: uuid });

// ── Руководитель ──

export const saveChatChannelSchema = z.strictObject({
  id: uuid,
  version: z.int().positive(),
  label: text(60).min(1, "Название канала"),
  enabled: z.boolean(),
  isDefault: z.boolean(),
});

export const chatFailureSchema = z.strictObject({ id: z.int().positive() });

// ── Скрипты в переписке (заготовленные ответы) ──
export const CHAT_TEMPLATE_TITLE_MAX = 80;
export const CHAT_TEMPLATE_BODY_MAX = 4000;
export const saveChatTemplateSchema = z.strictObject({
  /** нет — новый скрипт; есть — правка (с версией) */
  id: uuid.optional(),
  version: z.int().positive().optional(),
  title: requiredText(CHAT_TEMPLATE_TITLE_MAX, "Назовите скрипт — например, «Адрес шоурума»"),
  body: requiredText(CHAT_TEMPLATE_BODY_MAX, "Напишите текст скрипта"),
});
export const deleteChatTemplateSchema = z.strictObject({ id: uuid });
