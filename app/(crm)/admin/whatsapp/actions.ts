"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { canWriteFirst } from "@/lib/chat/limits";
import { chatFailureSchema, saveChatChannelSchema } from "@/lib/validation/chats";
import { defineAction } from "@/lib/server/action";
import { processPendingMedia } from "@/lib/server/chat/media";
import { AppError, conflict, mapDbError } from "@/lib/server/errors";
import { log } from "@/lib/server/log";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { waLogout, waReconnect } from "@/lib/server/wa/client";
import { replayFailure } from "@/lib/server/chat/failures";

// Подключение WhatsApp и каналы — только руководитель с подтверждённым входом (MFA).
// Изменения каналов пишутся в журнал действий триггерами базы.

const ADMIN = ["admin"] as const;

function revalidate() {
  revalidatePath("/admin/whatsapp");
  revalidatePath("/inbox");
}

/** Файлы отложенных сообщений — после ответа (не успеем — докачает крон). */
function downloadLater(ids: string[], requestId: string) {
  if (ids.length) after(() => processPendingMedia({ ids, limit: 10, budgetMs: 25_000, requestId }).catch(() => undefined));
}

export const saveChatChannelAction = defineAction({
  name: "chats.saveChannel",
  schema: saveChatChannelSchema,
  roles: ADMIN,
  rateLimit: { scope: "chat_channel_save", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data: current, error: curErr } = await admin.from("chat_channels").select("id, transport").eq("id", input.id).maybeSingle();
    if (curErr) throw mapDbError(curErr);
    const ch = z.object({ id: z.uuid(), transport: z.string() }).safeParse(current);
    if (!ch.success) throw new AppError("not_found", "Канал не найден.");
    if (input.isDefault && !canWriteFirst(ch.data.transport)) throw new AppError("invalid", "Основным может быть только канал WhatsApp: с него пишут первыми.");
    if (input.isDefault && !input.enabled) throw new AppError("invalid", "Выключенный канал не может быть основным.");

    // основной канал один: снимаем отметку с остальных до сохранения
    if (input.isDefault) {
      const { error } = await admin.from("chat_channels").update({ is_default_outbound: false }).eq("is_default_outbound", true).neq("id", input.id);
      if (error) throw mapDbError(error);
    }
    const { data, error } = await admin
      .from("chat_channels")
      .update({ label: input.label, enabled: input.enabled, is_default_outbound: input.isDefault })
      .eq("id", input.id)
      .eq("version", input.version)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidate();
    return { ok: true };
  },
});

export const replayChatFailureAction = defineAction({
  name: "chats.replayFailure",
  schema: chatFailureSchema,
  roles: ADMIN,
  rateLimit: { scope: "chat_failure_replay", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const r = await replayFailure(user, input.id, requestId);
    downloadLater(r.mediaMessageIds, requestId);
    revalidate();
    return { ok: r.ok, message: r.message };
  },
});

export const dismissChatFailureAction = defineAction({
  name: "chats.dismissFailure",
  schema: chatFailureSchema,
  roles: ADMIN,
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.rpc("svc_resolve_chat_webhook_failure", { p_actor: user.id, p_id: input.id, p_resolution: "dismissed" });
    if (error) throw mapDbError(error);
    revalidate();
    return { ok: true };
  },
});

// ── WhatsApp напрямую ──

export const reconnectWhatsAppAction = defineAction({
  name: "wa.reconnect",
  schema: z.strictObject({}),
  roles: ADMIN,
  rateLimit: { scope: "wa_reconnect", max: 10, windowSec: 600 },
  handler: async (_input, { user, requestId }) => {
    const ok = await waReconnect();
    log.info("wa_reconnect_requested", { request_id: requestId, user_id: user.id, ok });
    revalidate();
    return { ok, message: ok ? "Переподключаемся — через несколько секунд состояние обновится." : "Служба WhatsApp на сервере не отвечает." };
  },
});

/** Отвязать CRM от WhatsApp: телефон забудет это устройство, понадобится новый QR-код. */
export const logoutWhatsAppAction = defineAction({
  name: "wa.logout",
  schema: z.strictObject({}),
  roles: ADMIN,
  rateLimit: { scope: "wa_logout", max: 5, windowSec: 600 },
  handler: async (_input, { user, requestId }) => {
    const ok = await waLogout();
    log.warn("wa_logout_requested", { request_id: requestId, user_id: user.id, ok });
    revalidate();
    return { ok, message: ok ? "CRM отключена от WhatsApp. Для подключения отсканируйте новый QR-код." : "Служба WhatsApp на сервере не отвечает." };
  },
});
