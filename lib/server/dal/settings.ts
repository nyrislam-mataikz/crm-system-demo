import "server-only";
import { cache } from "react";
import { z } from "zod";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { mapDbError, notFound } from "../errors";
import { createUserClient } from "../supabase/user";

export type SettingsDTO = {
  version: number;
  measurementSlaDays: number;
  measurementSlaMode: "calendar" | "working";
  defaultPrepaymentPercent: string;
  workDays: number[];
  workStart: string;
  workEnd: string;
  quietStart: string;
  quietEnd: string;
  autoClaimOnReply: boolean;
  autoAssignLeads: boolean;
  tgMeasurerDetails: boolean;
  minMeasurementPhotos: number;
  /** Сколько минут после начала дня ночная очередь ждёт опоздавших на смену. */
  shiftGraceMinutes: number;
  /** Опоздавшему — такая доля заявок дня, %. */
  lateLeadShare: number;
  newLeadTg: "all_managers" | "admins" | "none";
};

const hhmm = (t: string) => t.slice(0, 5);

export const getSettings = cache(async (user: SessionUser): Promise<SettingsDTO> => {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db
    .from("settings")
    .select(
      "version, measurement_sla_days, measurement_sla_mode, default_prepayment_percent::text, work_days, work_start, work_end, quiet_start, quiet_end, " +
        "auto_claim_on_reply, auto_assign_leads, tg_measurer_details, min_measurement_photos, new_lead_tg, shift_grace_minutes, late_lead_share",
    )
    .maybeSingle();
  if (error) throw mapDbError(error);
  const r = z
    .object({
      version: z.number().int(),
      measurement_sla_days: z.number().int(),
      measurement_sla_mode: z.enum(["calendar", "working"]),
      default_prepayment_percent: z.string(),
      work_days: z.array(z.number().int()),
      work_start: z.string(),
      work_end: z.string(),
      quiet_start: z.string(),
      quiet_end: z.string(),
      auto_claim_on_reply: z.boolean(),
      auto_assign_leads: z.boolean(),
      tg_measurer_details: z.boolean(),
      min_measurement_photos: z.number().int(),
      new_lead_tg: z.enum(["all_managers", "admins", "none"]),
      shift_grace_minutes: z.number().int(),
      late_lead_share: z.number().int(),
    })
    .safeParse(data);
  if (!r.success) throw notFound();
  const s = r.data;
  return {
    version: s.version,
    measurementSlaDays: s.measurement_sla_days,
    measurementSlaMode: s.measurement_sla_mode,
    defaultPrepaymentPercent: s.default_prepayment_percent.replace(/\.00$/, ""),
    workDays: s.work_days,
    workStart: hhmm(s.work_start),
    workEnd: hhmm(s.work_end),
    quietStart: hhmm(s.quiet_start),
    quietEnd: hhmm(s.quiet_end),
    autoClaimOnReply: s.auto_claim_on_reply,
    autoAssignLeads: s.auto_assign_leads,
    tgMeasurerDetails: s.tg_measurer_details,
    minMeasurementPhotos: s.min_measurement_photos,
    newLeadTg: s.new_lead_tg,
    shiftGraceMinutes: s.shift_grace_minutes,
    lateLeadShare: s.late_lead_share,
  };
});
