import { z } from "zod";
import { isoDate, optionalText, requiredText, time, uuid } from "./common";

// Внутренний чат команды: схемы входа для Server Actions (лишние поля — ошибка).

export const TEAM_TEXT_MAX = 4000;
export const TEAM_GROUP_MAX = 200;

export const teamChatIdSchema = z.strictObject({ chatId: uuid });

export const teamOpenDirectSchema = z.strictObject({ userId: uuid });

export const teamSendTextSchema = z.strictObject({
  chatId: uuid,
  clientMsgId: uuid,
  text: requiredText(TEAM_TEXT_MAX, "Напишите сообщение."),
});

export const teamMarkReadSchema = z.strictObject({ chatId: uuid, seq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) });

export const teamMessageIdSchema = z.strictObject({ messageId: uuid });

export const teamGroupSchema = z.strictObject({
  title: requiredText(80, "Назовите группу."),
  memberIds: z.array(uuid).min(1, "Выберите участников.").max(TEAM_GROUP_MAX),
});

export const teamUpdateGroupSchema = teamGroupSchema.extend({ chatId: uuid });

/** single — одному; shared — общая (выполнил один — закрыта у всех); each — каждому своя. */
export const TEAM_TASK_MODES = ["single", "shared", "each"] as const;
export type TeamTaskMode = (typeof TEAM_TASK_MODES)[number];

export const teamCreateTaskSchema = z.strictObject({
  chatId: uuid,
  clientMsgId: uuid,
  mode: z.enum(TEAM_TASK_MODES),
  assigneeIds: z.array(uuid).min(1, "Кому задача?").max(TEAM_GROUP_MAX),
  title: requiredText(200, "Что нужно сделать?"),
  description: optionalText(2000),
  dueDate: isoDate,
  dueTime: time.default("18:00"),
});

export const teamTaskIdSchema = z.strictObject({ teamTaskId: uuid });
