import { z } from "zod";
import { isIsoDate } from "@/lib/domain/dates";
import { doorsSchema } from "@/lib/domain/measurement-form";
import { normalizePhone } from "@/lib/domain/phone";
import { text, uuid } from "./common";

// Ввод для действий с замером. strictObject: лишние поля — ошибка.

const version = z.int().positive();

export const createMeasurementSchema = z.strictObject({ dealId: uuid });

export const scheduleMeasurementSchema = z.strictObject({
  measurementId: uuid,
  version,
  measurerId: uuid,
  date: z.string().refine(isIsoDate, "Укажите дату"),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Укажите время"),
  durationMin: z.int().min(15).max(480),
  instructions: text(1000).nullable().optional(),
  lateReason: text(500).nullable().optional(),
});

export const cancelMeasurementSchema = z.strictObject({ measurementId: uuid, version, reason: text(500).min(3, "Укажите причину отмены") });

export const measurementHeaderSchema = z.strictObject({
  customerName: text(120).min(1, "Укажите имя клиента"),
  customerPhone: z
    .string()
    .trim()
    .max(40)
    .transform((v, ctx) => {
      const e164 = normalizePhone(v);
      if (!e164) {
        ctx.addIssue({ code: "custom", message: "Проверьте номер телефона" });
        return z.NEVER;
      }
      return e164;
    }),
  city: text(80).nullable(),
  address: text(500).nullable(),
  formDate: z
    .string()
    .refine(isIsoDate, "Укажите дату")
    .nullable(),
  productionTermDays: z.int().min(1, "Срок — от 1 дня").max(365, "Срок — до 365 дней").nullable(),
  installationRequired: z.boolean().nullable(),
  measurerNotes: text(2000).nullable(),
});

export const saveMeasurementFormSchema = z.strictObject({
  measurementId: uuid,
  version,
  header: measurementHeaderSchema,
  doors: doorsSchema,
});

export const completeMeasurementSchema = z.strictObject({ measurementId: uuid, version });
