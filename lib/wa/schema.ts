import { z } from "zod";
import { UUID_RE } from "@/lib/wazzup/schema";

// События моста WhatsApp (wa-bridge) → CRM. Мост наш, но данные всё равно проверяются: одно непонятное
// сообщение не должно мешать принять остальные. Необязательные блоки, не прошедшие проверку, отбрасываются.

const str = (max: number) => z.string().max(max);
const id = z.string().regex(UUID_RE).transform((s) => s.toLowerCase());
const phone = z.string().regex(/^[1-9][0-9]{5,19}$/);

export const BRIDGE_MESSAGE_TYPES = ["text", "image", "audio", "video", "document", "vcard", "geo", "missing_call", "unsupported"] as const;

export const bridgeMessageSchema = z.looseObject({
  id,
  channel_external_id: id,
  chat_id: phone,
  ts: str(40),
  from_me: z.boolean(),
  own: z.boolean().optional().catch(undefined),
  history: z.boolean().optional().catch(undefined),
  catchup: z.boolean().optional().catch(undefined),
  type: z.enum(BRIDGE_MESSAGE_TYPES),
  text: str(20_000).optional().catch(undefined),
  media: z
    .object({ url: str(2048), mime: str(100).optional(), filename: str(200).optional(), size: z.number().int().nonnegative().optional() })
    .optional()
    .catch(undefined),
  quoted_id: id.optional().catch(undefined),
  contact_name: str(300).optional().catch(undefined),
  status: z.enum(["sent", "delivered", "read", "error"]).optional().catch(undefined),
  edited: z.boolean().optional().catch(undefined),
  deleted: z.boolean().optional().catch(undefined),
  location: z.object({ lat: z.number(), lng: z.number() }).optional().catch(undefined),
  raw: z.unknown().optional(),
});

export const bridgeStatusSchema = z.object({
  id,
  status: z.enum(["sent", "delivered", "read", "failed"]),
  at: str(40),
  error_code: str(64).optional(),
});

export const bridgeChannelSchema = z.object({
  external_id: id,
  plain_id: phone,
  state: z.string().regex(/^[A-Za-z]{1,40}$/),
  name: str(120).optional(),
});

export const bridgeEnvelopeSchema = z.looseObject({
  channel: z.unknown().optional(),
  messages: z.array(z.unknown()).max(1000).optional(),
  statuses: z.array(z.unknown()).max(1000).optional(),
});

export type BridgeMessage = z.infer<typeof bridgeMessageSchema>;
export type BridgeStatus = z.infer<typeof bridgeStatusSchema>;
export type BridgeChannel = z.infer<typeof bridgeChannelSchema>;
