import { z } from "zod";
import { COLOR_KEYS } from "@/lib/domain/stages";
import { percent, requiredText, time, uuid, version } from "./common";

export const colorKeySchema = z.enum(COLOR_KEYS);

export const updateStageSchema = z.strictObject({ stageId: uuid, version, name: requiredText(60, "Название этапа"), colorKey: colorKeySchema });
export const moveStageOrderSchema = z.strictObject({ stageId: uuid, direction: z.enum(["up", "down"]) });
export const addStageSchema = z.strictObject({ name: requiredText(60, "Название этапа"), colorKey: colorKeySchema, afterStageId: uuid });
export const archiveStageSchema = z.strictObject({ stageId: uuid, version });

export const updateSettingsSchema = z
  .strictObject({
    version,
    measurementSlaDays: z.coerce.number().int().min(1, "От 1 дня").max(30, "До 30 дней"),
    defaultPrepaymentPercent: percent,
    workStart: time,
    workEnd: time,
    quietStart: time,
    quietEnd: time,
    workDays: z.array(z.int().min(1).max(7)).min(1, "Хотя бы один рабочий день").max(7),
    autoClaimOnReply: z.boolean(),
    autoAssignLeads: z.boolean(),
    tgMeasurerDetails: z.boolean(),
    minMeasurementPhotos: z.coerce.number().int().min(0).max(20),
    newLeadTg: z.enum(["all_managers", "admins", "none"]),
    shiftGraceMinutes: z.coerce.number().int().min(0, "От 0 минут").max(180, "До 180 минут"),
    lateLeadShare: z.coerce.number().int().min(10, "От 10%").max(100, "До 100%"),
  })
  .refine((v) => v.workEnd > v.workStart, { message: "Конец рабочего дня позже начала", path: ["workEnd"] });
