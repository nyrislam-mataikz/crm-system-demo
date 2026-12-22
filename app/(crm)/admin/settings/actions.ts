"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { updateSettingsSchema } from "@/lib/validation/admin";
import { defineAction } from "@/lib/server/action";
import { auditEvent } from "@/lib/server/audit";
import { siteWebhookToken, siteWebhookUrl } from "@/lib/server/env";
import { AppError, conflict, mapDbError } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";

export const updateSettingsAction = defineAction({
  name: "settings.update",
  schema: updateSettingsSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("settings")
      .update({
        measurement_sla_days: input.measurementSlaDays,
        default_prepayment_percent: input.defaultPrepaymentPercent,
        work_start: input.workStart,
        work_end: input.workEnd,
        quiet_start: input.quietStart,
        quiet_end: input.quietEnd,
        work_days: input.workDays,
        auto_claim_on_reply: input.autoClaimOnReply,
        auto_assign_leads: input.autoAssignLeads,
        tg_measurer_details: input.tgMeasurerDetails,
        min_measurement_photos: input.minMeasurementPhotos,
        new_lead_tg: input.newLeadTg,
        shift_grace_minutes: input.shiftGraceMinutes,
        late_lead_share: input.lateLeadShare,
        updated_by: user.id,
      })
      .eq("id", true)
      .eq("version", input.version)
      .select("version")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidatePath("/admin/settings");
    return { ok: true };
  },
});

/** Адрес для форм сайта (с секретом) — только по нажатию, с записью в журнал. */
export const revealSiteUrlAction = defineAction({
  name: "settings.revealSiteUrl",
  schema: z.strictObject({}),
  roles: ["admin"],
  rateLimit: { scope: "site_reveal", max: 10, windowSec: 600 },
  handler: async (_input, { user, requestId }) => {
    const token = siteWebhookToken();
    if (!token) throw new AppError("guard", "На сервере не задан секрет SITE_WEBHOOK_TOKEN.");
    await auditEvent({ action: "site.webhook_url_revealed", actorId: user.id, requestId });
    return { url: siteWebhookUrl(token) };
  },
});
