"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { removeSipLineSchema, saveExtensionSchema, saveSipLineSchema } from "@/lib/validation/calls";
import { defineAction } from "@/lib/server/action";
import { auditEvent } from "@/lib/server/audit";
import { AppError, mapDbError } from "@/lib/server/errors";
import { checkSipuni, sipuniUrls } from "@/lib/server/sipuni/admin";
import { removeSipLine, saveSipLine } from "@/lib/server/softphone-lines";
import { createAdminClient } from "@/lib/server/supabase/admin";

// Телефония — только руководитель с подтверждённым входом (MFA).

const ADMIN = ["admin"] as const;

export const saveExtensionAction = defineAction({
  name: "telephony.saveExtension",
  schema: saveExtensionSchema,
  roles: ADMIN,
  rateLimit: { scope: "telephony_ext", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.rpc("svc_set_sipuni_ext", { p_actor: user.id, p_user: input.userId, p_ext: input.ext });
    if (error) throw mapDbError(error);
    revalidatePath("/admin/telephony");
    return { ok: true };
  },
});

export const checkSipuniAction = defineAction({
  name: "telephony.check",
  schema: z.strictObject({}),
  roles: ADMIN,
  rateLimit: { scope: "telephony_check", max: 10, windowSec: 600 },
  handler: async () => {
    const r = await checkSipuni();
    return r.ok
      ? { ok: true, message: `Связь есть. Сотрудников в Sipuni: ${r.operators.length}.`, operators: r.operators }
      : { ok: false, message: r.message, operators: [] };
  },
});

/** Полные адреса для кабинета Sipuni (с секретом) — только по нажатию, с записью в журнал. */
export const revealSipuniUrlsAction = defineAction({
  name: "telephony.revealUrls",
  schema: z.strictObject({}),
  roles: ADMIN,
  rateLimit: { scope: "telephony_reveal", max: 10, windowSec: 600 },
  handler: async (_input, { user, requestId }) => {
    const urls = sipuniUrls();
    if (!urls) throw new AppError("guard", "На сервере не задан секрет вебхука SIPUNI_WEBHOOK_TOKEN.");
    await auditEvent({ action: "telephony.webhook_url_revealed", actorId: user.id, requestId });
    return urls;
  },
});

export const setCallAutoDealAction = defineAction({
  name: "telephony.autoDeal",
  schema: z.strictObject({ enabled: z.boolean() }),
  roles: ADMIN,
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.from("settings").update({ call_auto_deal: input.enabled }).eq("id", true);
    if (error) throw mapDbError(error);
    revalidatePath("/admin/telephony");
    return { ok: true };
  },
});

// ── SIP-номера звонилки: пароль только записывается — ни на экран, ни в журнал он не попадает ──

export const saveSipLineAction = defineAction({
  name: "telephony.saveSipLine",
  schema: saveSipLineSchema,
  roles: ADMIN,
  rateLimit: { scope: "telephony_sip", max: 20, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const { replaced } = await saveSipLine({ ext: input.ext, login: input.login, password: input.password, server: input.server });
    await auditEvent({ action: "telephony.sip_line_saved", actorId: user.id, meta: { ext: input.ext, replaced }, requestId });
    revalidatePath("/admin/telephony");
    return { replaced };
  },
});

export const removeSipLineAction = defineAction({
  name: "telephony.removeSipLine",
  schema: removeSipLineSchema,
  roles: ADMIN,
  rateLimit: { scope: "telephony_sip", max: 20, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const { removed } = await removeSipLine(input.ext);
    if (!removed) throw new AppError("not_found", "Такого номера уже нет — обновите страницу.");
    await auditEvent({ action: "telephony.sip_line_removed", actorId: user.id, meta: { ext: input.ext }, requestId });
    revalidatePath("/admin/telephony");
    return { ok: true };
  },
});
