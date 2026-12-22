import { z } from "zod";
import { INSTRUCTIONS_MAX, KB_ENTRY_MAX } from "@/lib/ai/prompt";
import { requiredText, text, uuid } from "./common";

// Ввод вкладки «ИИ» (только руководитель) и переключателя ИИ в чате.

const version = z.int().positive();

export const saveAiSettingsSchema = z.strictObject({
  version,
  enabled: z.boolean(),
  instructions: text(INSTRUCTIONS_MAX),
  schedule: z.enum(["always", "off_hours", "work_hours"]),
  replyDelaySec: z.int().min(5, "Задержка — от 5 секунд").max(120, "Задержка — до 120 секунд"),
  managerPauseMin: z.int().min(0, "Пауза — от 0 минут").max(1440, "Пауза — до 1440 минут (сутки)"),
  handoffEnabled: z.boolean(),
  newClientsOnly: z.boolean(),
});

export const addKnowledgeSchema = z.strictObject({
  title: requiredText(200, "Назовите запись"),
  content: requiredText(KB_ENTRY_MAX, "Напишите текст"),
});
export const updateKnowledgeSchema = addKnowledgeSchema.extend({ id: uuid, version });
export const deleteKnowledgeSchema = z.strictObject({ id: uuid });

/** Проверка ответа без отправки клиенту: инструкция из формы (ещё не сохранённая), база знаний — сохранённая. */
export const testAiSchema = z.strictObject({
  instructions: text(INSTRUCTIONS_MAX),
  handoffEnabled: z.boolean(),
  messages: z
    .array(z.strictObject({ role: z.enum(["user", "model"]), text: requiredText(2000, "Пустое сообщение") }))
    .min(1)
    .max(20)
    .refine((m) => m.at(-1)?.role === "user", "Последнее сообщение — от клиента"),
});

export const setThreadAiSchema = z.strictObject({ threadId: uuid, on: z.boolean() });
