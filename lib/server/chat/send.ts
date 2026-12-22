import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { allowedOutboundKinds, chatTextLimit, OUTBOUND_FILE_MAX_BYTES } from "@/lib/chat/limits";
import { outboundKindFor, sanitizeFilename, sniffMime } from "@/lib/chat/media-types";
import { cleanText, truncate } from "@/lib/text";
import { WA_ERROR_TEXT, waErrorKind } from "@/lib/wa/errors";
import { previewFor } from "@/lib/wazzup/normalize";
import { UUID_RE } from "@/lib/wazzup/schema";
import type { SessionUser } from "../auth";
import { assertThreadAccess, type ThreadAuthz } from "../authz";
import { AppError, mapDbError } from "../errors";
import { errorFields, log } from "../log";
import { getLibraryFile } from "../dal/library";
import { createAdminClient, type AdminClient } from "../supabase/admin";
import { waSend } from "../wa/client";
import { CHAT_MEDIA_BUCKET, mediaPath, signedMediaUrl } from "./media";

// Отправка клиенту в три шага:
// 1) svc_create_outbound_chat_message — строка «отправляется»; повтор с тем же client_msg_id не отправляет второй раз;
// 2) через WhatsApp напрямую — POST /send в мост на этом сервере;
// 3) итог: принято (id сообщения) | ошибка с понятным текстом | «не подтверждено» (таймаут — без автоповтора,
//    чтобы клиент не получил дубль; если сообщение всё-таки ушло, эхо это покажет).

export type SendResult = { messageId: string; status: string; claimed: boolean; error: string | null };

const createdRow = z.object({
  message_id: z.uuid(),
  existing: z.boolean(),
  status: z.string(),
  channel_external_id: z.string().regex(UUID_RE).optional(),
  provider: z.enum(["wazzup", "baileys"]).optional(),
  chat_type: z.string().optional(),
  chat_id: z.string().optional(),
  claimed: z.boolean().optional(),
});
type Created = z.infer<typeof createdRow>;

type CreateArgs = {
  type: "text" | "image" | "video" | "audio" | "document";
  body: string | null;
  preview: string;
  quotedExternalId: string | null;
  media: { storage_path: string; mime: string; size: number; filename: string | null } | null;
};

async function createOutbound(admin: AdminClient, user: SessionUser, thread: ThreadAuthz, clientMsgId: string, a: CreateArgs): Promise<Created> {
  const { data, error } = await admin.rpc("svc_create_outbound_chat_message", {
    p_actor: user.id,
    p_thread_id: thread.id,
    p_client_msg_id: clientMsgId,
    p_type: a.type,
    p_body: a.body,
    p_preview: a.preview,
    p_quoted_external_id: a.quotedExternalId,
    p_media: a.media,
  });
  if (error) throw mapDbError(error); // guard:chat_channel_unavailable → понятный текст
  return createdRow.parse(data);
}

type Payload = { type: CreateArgs["type"]; text?: string; contentUri?: string; mime?: string; filename?: string | null };

async function finalize(admin: AdminClient, c: Created, externalId: string, requestId: string): Promise<SendResult> {
  const { error } = await admin.rpc("svc_finalize_outbound_chat_message", { p_message_id: c.message_id, p_external_id: externalId });
  if (error) log.error("chat_finalize_failed", { request_id: requestId, ...errorFields(error) });
  return { messageId: c.message_id, status: "accepted", claimed: Boolean(c.claimed), error: null };
}

/** Прямое подключение WhatsApp: мост на этом же сервере. */
async function deliverViaBridge(admin: AdminClient, c: Created, p: Payload, refMessageId: string | null, requestId: string): Promise<SendResult> {
  const claimed = Boolean(c.claimed);
  const res = await waSend(
    {
      chat_id: c.chat_id ?? "",
      type: p.type,
      ...(p.text ? { text: p.text } : {}),
      ...(p.contentUri && p.mime ? { media: { url: p.contentUri, mime: p.mime, filename: p.filename ?? null } } : {}),
      quoted_id: refMessageId,
    },
    requestId,
  );
  if (res.ok) return finalize(admin, c, res.externalId, requestId);
  if (res.uncertain) {
    await admin.rpc("svc_fail_outbound_chat_message", { p_message_id: c.message_id, p_status: "unknown", p_error_code: res.code ?? "unconfirmed", p_error_text: null });
    return { messageId: c.message_id, status: "unknown", claimed, error: WA_ERROR_TEXT.timeout };
  }
  const kind = res.status === 0 ? "not_connected" : waErrorKind(res.code, res.status);
  await admin.rpc("svc_fail_outbound_chat_message", { p_message_id: c.message_id, p_status: "failed", p_error_code: res.code ?? "bridge_unreachable", p_error_text: res.message });
  return { messageId: c.message_id, status: "failed", claimed, error: WA_ERROR_TEXT[kind] };
}

async function deliver(admin: AdminClient, c: Created, p: Payload, refMessageId: string | null, requestId: string): Promise<SendResult> {
  if (c.provider === "baileys") return deliverViaBridge(admin, c, p, refMessageId, requestId);
  // Wazzup отключён (06.11.2026, сообщения идут только через WhatsApp напрямую): старые каналы не отправляют
  await admin.rpc("svc_fail_outbound_chat_message", { p_message_id: c.message_id, p_status: "failed", p_error_code: "channel_off", p_error_text: null });
  return { messageId: c.message_id, status: "failed", claimed: Boolean(c.claimed), error: "Этот канал отключён. Напишите клиенту в WhatsApp из карточки сделки." };
}

function checkTextLength(text: string, thread: ThreadAuthz): void {
  const limit = chatTextLimit(thread.chatType, thread.transport);
  if (text.length > limit) throw new AppError("invalid", `Слишком длинное сообщение: в этом мессенджере — не больше ${limit} символов.`);
}

export async function sendText(
  user: SessionUser,
  input: { threadId: string; clientMsgId: string; text: string; replyToExternalId?: string | null },
  requestId: string,
): Promise<SendResult> {
  const thread = await assertThreadAccess(user, input.threadId, "send");
  const text = cleanText(input.text, 10_000);
  if (!text) throw new AppError("invalid", "Введите сообщение.");
  checkTextLength(text, thread);

  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
  const c = await createOutbound(admin, user, thread, input.clientMsgId, {
    type: "text",
    body: text,
    preview: previewFor({ type: "text", body: text }),
    quotedExternalId: input.replyToExternalId ?? null,
    media: null,
  });
  if (c.existing) return { messageId: c.message_id, status: c.status, claimed: false, error: null };
  return deliver(admin, c, { type: "text", text }, input.replyToExternalId ?? null, requestId);
}

/** Второй id из первого — для подписи к файлу: повтор отправки с тем же id даёт ту же подпись, а не новую. */
export function derivedUuid(base: string, salt: string): string {
  const h = createHash("sha256").update(`${base}:${salt}`).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export async function sendMedia(
  user: SessionUser,
  input: { threadId: string; clientMsgId: string; bytes: Uint8Array; declaredMime: string | null; filename: string | null; caption: string | null },
  requestId: string,
): Promise<SendResult> {
  const thread = await assertThreadAccess(user, input.threadId, "send");
  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });

  // повтор того же отправления — не загружаем файл второй раз
  const { data: prev, error: prevErr } = await admin
    .from("chat_messages")
    .select("id, status")
    .eq("sender_id", user.id)
    .eq("client_msg_id", input.clientMsgId)
    .maybeSingle();
  if (prevErr) throw mapDbError(prevErr);
  if (prev) {
    const p = z.object({ id: z.uuid(), status: z.string() }).parse(prev);
    return { messageId: p.id, status: p.status, claimed: false, error: null };
  }

  const mime = sniffMime(input.bytes, input.declaredMime);
  const kind = mime ? outboundKindFor(mime) : null;
  if (!mime || !kind) throw new AppError("invalid", "Такой файл не отправить. Можно: фото JPG/PNG, PDF, Word, Excel, видео MP4, аудио.");
  if (!allowedOutboundKinds(thread.chatType).includes(kind)) {
    throw new AppError("invalid", thread.chatType === "instagram" ? "В Instagram можно отправить только фото." : "Этот мессенджер такой файл не принимает.");
  }
  if (input.bytes.byteLength > OUTBOUND_FILE_MAX_BYTES) throw new AppError("invalid", "Файл больше 10 МБ — такие отправить нельзя.");
  const caption = cleanText(input.caption, 10_000) ?? null;
  if (caption) checkTextLength(caption, thread);
  const filename = sanitizeFilename(input.filename);

  const path = mediaPath(thread.channelId, mime);
  const { error: upErr } = await admin.storage.from(CHAT_MEDIA_BUCKET).upload(path, input.bytes, { contentType: mime, upsert: false });
  if (upErr) {
    log.error("chat_outbound_store_failed", { request_id: requestId, ...errorFields(upErr) });
    throw new AppError("internal", "Не удалось сохранить файл. Попробуйте ещё раз.");
  }

  let c: Created;
  try {
    c = await createOutbound(admin, user, thread, input.clientMsgId, {
      type: kind,
      body: null,
      preview: previewFor({ type: kind, filename: filename ?? undefined }),
      quotedExternalId: null,
      media: { storage_path: path, mime, size: input.bytes.byteLength, filename },
    });
  } catch (err) {
    // канал недоступен или нет прав — загруженный файл не нужен
    await admin.storage.from(CHAT_MEDIA_BUCKET).remove([path]);
    throw err;
  }
  if (c.existing) return { messageId: c.message_id, status: c.status, claimed: false, error: null };

  // файл забирается по ссылке сразу (Wazzup или мост на этом сервере); ссылка на 10 минут, документ — с именем файла
  const url = await signedMediaUrl(path, kind === "document" && filename ? filename : false, requestId, 600);
  if (!url) {
    await admin.rpc("svc_fail_outbound_chat_message", { p_message_id: c.message_id, p_status: "failed", p_error_code: "sign_failed", p_error_text: null });
    return { messageId: c.message_id, status: "failed", claimed: Boolean(c.claimed), error: "Не удалось подготовить файл к отправке. Попробуйте ещё раз." };
  }
  const sent = await deliver(admin, c, { type: kind, contentUri: url, mime, filename }, null, requestId);
  if (!caption || sent.status !== "accepted") return sent;

  // подпись — отдельным сообщением (так было с Wazzup; в переписке CRM — те же две строки)
  const cc = await createOutbound(admin, user, thread, derivedUuid(input.clientMsgId, "caption"), {
    type: "text",
    body: caption,
    preview: truncate(caption.replace(/\s+/g, " "), 200),
    quotedExternalId: null,
    media: null,
  });
  if (cc.existing) return sent;
  const captionSent = await deliver(admin, cc, { type: "text", text: caption }, null, requestId);
  return { ...sent, claimed: sent.claimed || captionSent.claimed, error: captionSent.error ? `Файл отправлен, подпись — нет: ${captionSent.error}` : null };
}

/**
 * Файл из раздела «Файлы» (образцы дверей): сообщение ссылается на тот же файл в хранилище — без новой копии.
 * Повтор с тем же clientMsgId не отправляет второй раз.
 */
export async function sendLibraryFile(
  user: SessionUser,
  input: { threadId: string; clientMsgId: string; fileId: string },
  requestId: string,
): Promise<SendResult> {
  const thread = await assertThreadAccess(user, input.threadId, "send");
  const file = await getLibraryFile(user, input.fileId);
  if (!allowedOutboundKinds(thread.chatType).includes(file.kind)) {
    throw new AppError("invalid", thread.chatType === "instagram" ? "В Instagram можно отправить только фото." : "Этот мессенджер такой файл не принимает.");
  }
  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
  const c = await createOutbound(admin, user, thread, input.clientMsgId, {
    type: file.kind,
    body: null,
    preview: previewFor({ type: file.kind, filename: file.filename ?? undefined }),
    quotedExternalId: null,
    media: { storage_path: file.storage_path, mime: file.mime, size: file.size_bytes, filename: file.filename },
  });
  if (c.existing) return { messageId: c.message_id, status: c.status, claimed: false, error: null };
  const url = await signedMediaUrl(file.storage_path, file.kind === "document" && file.filename ? file.filename : false, requestId, 600);
  if (!url) {
    await admin.rpc("svc_fail_outbound_chat_message", { p_message_id: c.message_id, p_status: "failed", p_error_code: "sign_failed", p_error_text: null });
    return { messageId: c.message_id, status: "failed", claimed: Boolean(c.claimed), error: "Не удалось подготовить файл к отправке. Попробуйте ещё раз." };
  }
  return deliver(admin, c, { type: file.kind, contentUri: url, mime: file.mime, filename: file.filename }, null, requestId);
}

/**
 * Ответ ИИ-помощника: та же доставка, что у ответа сотрудника, но строка — от «ИИ» (без сотрудника, без «кто ответил —
 * тот ответственный»). clientMsgId выводится из сообщения клиента, на которое отвечаем: повтор задачи не отправит
 * второй ответ на то же самое.
 */
export async function sendAiText(input: { threadId: string; clientMsgId: string; text: string }, requestId: string): Promise<SendResult> {
  const text = cleanText(input.text, 4000);
  if (!text) throw new AppError("invalid", "Пустой ответ.");
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.rpc("svc_create_ai_chat_message", {
    p_thread_id: input.threadId,
    p_client_msg_id: input.clientMsgId,
    p_body: text,
    p_preview: previewFor({ type: "text", body: text }),
  });
  if (error) throw mapDbError(error);
  const c = createdRow.parse(data);
  if (c.existing) return { messageId: c.message_id, status: c.status, claimed: false, error: null };
  return deliver(admin, c, { type: "text", text }, null, requestId);
}
