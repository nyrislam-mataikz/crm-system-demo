import { z } from "zod";

// Схемы Wazzup API v3: вебхук и ответы, которыми пользуемся. Wazzup со временем добавляет поля, поэтому лишние
// поля не считаются ошибкой, а проверяется то, чем мы пользуемся. Каждое сообщение разбирается отдельно —
// одно «кривое» сообщение не мешает принять остальные.

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (max: number) => z.string().max(max);
const wzId = z.string().regex(UUID_RE).transform((s) => s.toLowerCase());
const wzError = z.object({ error: str(100).optional(), description: str(1000).optional() });

export const webhookEnvelopeSchema = z.looseObject({
  test: z.boolean().optional(),
  messages: z.array(z.unknown()).max(1000).optional(),
  statuses: z.array(z.unknown()).max(1000).optional(),
  channelsUpdates: z.array(z.unknown()).max(500).optional(),
  createContact: z.unknown().optional(),
  createDeal: z.unknown().optional(),
  templateStatus: z.unknown().optional(),
});

// Необязательные блоки, не прошедшие проверку, отбрасываются (.catch), а не валят всё сообщение:
// заявка с непонятным вложением лучше, чем потерянная заявка.
export const wazzupMessageSchema = z.looseObject({
  messageId: wzId,
  channelId: wzId,
  chatType: str(20),
  chatId: str(200),
  dateTime: str(40).optional(),
  type: str(40),
  isEcho: z.boolean().optional().catch(undefined),
  contact: z
    .object({ name: str(500).optional(), avatarUri: str(4096).optional(), username: str(200).optional(), phone: str(40).optional() })
    .optional()
    .catch(undefined),
  text: str(20000).optional().catch(undefined),
  contentUri: str(4096).optional().catch(undefined),
  status: str(20).optional().catch(undefined),
  error: wzError.optional().catch(undefined),
  authorName: str(300).optional().catch(undefined),
  authorId: str(64).optional().catch(undefined),
  quotedMessage: z.looseObject({ messageId: wzId.optional() }).optional().catch(undefined),
  sentFromApp: z.boolean().optional().catch(undefined),
  isEdited: z.boolean().optional().catch(undefined),
  isDeleted: z.boolean().optional().catch(undefined),
});

export const wazzupStatusSchema = z.object({
  messageId: wzId,
  timestamp: str(40).optional(),
  status: str(20),
  error: wzError.optional().catch(undefined),
});

export const channelUpdateSchema = z.object({
  channelId: wzId,
  state: z.string().regex(/^[A-Za-z]{1,40}$/),
});

// ── Ответы API ──

export const channelSchema = z.object({
  channelId: wzId,
  transport: z.string().regex(/^[a-z]{2,20}$/),
  plainId: str(100).nullable().optional(),
  state: z.string().regex(/^[A-Za-z]{1,40}$/),
});

export const channelsResponseSchema = z.array(z.unknown()).max(500);
export const sendResponseSchema = z.object({ messageId: wzId, chatId: str(200).optional() });
export const webhooksResponseSchema = z.object({
  webhooksUri: str(300).nullable().optional(),
  subscriptions: z.record(z.string(), z.union([z.boolean(), z.string()])).optional(),
});

/** Тело ошибки бывает в двух видах: {error: "CODE"} и {error: {code: "CODE"}}. */
export const errorBodySchema = z.object({
  error: z.union([str(100), z.object({ code: str(100) })]).optional(),
  description: str(1000).optional(),
});

export type WazzupMessage = z.infer<typeof wazzupMessageSchema>;
export type WazzupStatus = z.infer<typeof wazzupStatusSchema>;
export type WazzupChannel = z.infer<typeof channelSchema>;
