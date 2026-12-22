"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  applyChatLocationSchema,
  chatThreadSchema,
  deleteChatTemplateSchema,
  dismissChatAwaitingSchema,
  saveChatTemplateSchema,
  sendChatTextSchema,
  startChatThreadSchema,
} from "@/lib/validation/chats";
import { setThreadAiSchema } from "@/lib/validation/ai";
import { defineAction } from "@/lib/server/action";
import { auditEvent } from "@/lib/server/audit";
import { assertDealAccess, assertThreadAccess } from "@/lib/server/authz";
import { sendLibraryFile, sendText } from "@/lib/server/chat/send";
import { uuid } from "@/lib/validation/common";
import { AppError, conflict, mapDbError, notFound } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { createUserClient } from "@/lib/server/supabase/user";

const STAFF = ["admin", "manager"] as const;

export const sendChatTextAction = defineAction({
  name: "chat.sendText",
  schema: sendChatTextSchema,
  roles: STAFF,
  rateLimit: { scope: "chat_send_text", max: 30, windowSec: 60 },
  handler: async (input, { user, requestId }) => sendText(user, input, requestId),
});

/** Файл из раздела «Файлы» клиенту (кнопка «Скрипты» → «Файлы»): по одному на вызов, папку — по очереди. */
export const sendLibraryFileAction = defineAction({
  name: "chat.sendLibraryFile",
  schema: z.strictObject({ threadId: uuid, clientMsgId: uuid, fileId: uuid }),
  roles: STAFF,
  rateLimit: { scope: "chat_send_library", max: 60, windowSec: 60 },
  handler: async (input, { user, requestId }) => sendLibraryFile(user, input, requestId),
});

/** Сотрудник открыл чат — для него чат больше не «непрочитанный». */
export const markChatThreadReadAction = defineAction({
  name: "chat.markRead",
  schema: chatThreadSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const thread = await assertThreadAccess(user, input.threadId, "view");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    // момент прочтения ставят часы базы — те же, что отмечают получение сообщения
    const { error } = await admin.rpc("svc_mark_chat_thread_read", { p_user: user.id, p_thread_id: thread.id });
    if (error) throw mapDbError(error);
    return { ok: true };
  },
});

/** «Ответ не нужен» (клиент написал «спасибо»): снять отметку «ждёт ответа». */
export const dismissChatAwaitingAction = defineAction({
  name: "chat.dismissAwaiting",
  schema: dismissChatAwaitingSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const thread = await assertThreadAccess(user, input.threadId, "send");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    // только если клиент не написал заново с тех пор, как менеджер смотрел чат
    const { data, error } = await admin
      .from("chat_threads")
      .update({ awaiting_reply_since: null })
      .eq("id", thread.id)
      .eq("awaiting_reply_since", input.since)
      .select("id");
    if (error) throw mapDbError(error);
    revalidatePath("/");
    return { cleared: (data ?? []).length > 0 };
  },
});

/** ИИ-помощник в этом чате: выключить (менеджер ведёт клиента сам) или включить обратно (снимает и паузу после передачи). */
export const setThreadAiAction = defineAction({
  name: "chat.setAi",
  schema: setThreadAiSchema,
  roles: STAFF,
  rateLimit: { scope: "chat_set_ai", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const thread = await assertThreadAccess(user, input.threadId, "send");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.rpc("svc_set_thread_ai", { p_thread_id: thread.id, p_paused_until: input.on ? null : "infinity", p_await: false });
    if (error) throw mapDbError(error);
    await auditEvent({ action: "chat.ai_toggled", actorId: user.id, table: "chat_threads", recordId: thread.id, meta: { on: input.on }, requestId });
    return { on: input.on };
  },
});

/** Геолокация из чата → точка замера в сделке. */
export const applyChatLocationAction = defineAction({
  name: "chat.applyLocation",
  schema: applyChatLocationSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "edit");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_apply_chat_location_to_deal", { p_actor: user.id, p_message_id: input.messageId, p_deal_id: deal.id });
    if (error) throw mapDbError(error);
    const number = z.number().parse(data);
    revalidatePath(`/deals/${number}`);
    return { dealNumber: number };
  },
});

/** Написать клиенту сделки первым в WhatsApp (чат — его номер телефона). */
export const startChatThreadAction = defineAction({
  name: "chat.startThread",
  schema: startChatThreadSchema,
  roles: STAFF,
  rateLimit: { scope: "chat_start_thread", max: 20, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "send_message");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_start_chat_thread", { p_actor: user.id, p_deal_id: deal.id, p_channel_id: input.channelId });
    if (error) throw mapDbError(error);
    revalidatePath(`/deals/${deal.number}`);
    return { threadId: z.uuid().parse(data) };
  },
});

// ── Скрипты в переписке ──
// Добавить может любой менеджер; править и удалять — автор или руководитель. Всё пишется в журнал (триггер аудита).

async function assertTemplateEditable(user: { id: string; role: string }, id: string): Promise<void> {
  const db = await createUserClient();
  const { data, error } = await db.from("chat_templates").select("created_by").eq("id", id).maybeSingle();
  if (error) throw mapDbError(error);
  const r = z.object({ created_by: z.uuid() }).nullable().parse(data);
  if (!r) throw notFound();
  if (user.role !== "admin" && r.created_by !== user.id) throw new AppError("forbidden", "Править и удалять скрипт может его автор или руководитель.");
}

export const saveChatTemplateAction = defineAction({
  name: "chat.saveTemplate",
  schema: saveChatTemplateSchema,
  roles: STAFF,
  rateLimit: { scope: "chat_template", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    if (!input.id) {
      const { data, error } = await admin.from("chat_templates").insert({ title: input.title, body: input.body, created_by: user.id }).select("id").single();
      if (error) throw mapDbError(error);
      return { id: z.object({ id: z.uuid() }).parse(data).id };
    }
    if (!input.version) throw new AppError("invalid", "Проверьте введённые данные.");
    await assertTemplateEditable(user, input.id);
    const { data, error } = await admin
      .from("chat_templates")
      .update({ title: input.title, body: input.body })
      .eq("id", input.id)
      .eq("version", input.version)
      .is("deleted_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    return { id: input.id };
  },
});

export const deleteChatTemplateAction = defineAction({
  name: "chat.deleteTemplate",
  schema: deleteChatTemplateSchema,
  roles: STAFF,
  rateLimit: { scope: "chat_template", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    await assertTemplateEditable(user, input.id);
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.from("chat_templates").update({ deleted_at: new Date().toISOString(), deleted_by: user.id }).eq("id", input.id).is("deleted_at", null);
    if (error) throw mapDbError(error);
    return { ok: true };
  },
});
