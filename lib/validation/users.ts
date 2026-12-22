import { z } from "zod";
import { normalizePhone } from "@/lib/domain/phone";
import { emailSchema } from "./auth";
import { text } from "./common";

export const roleSchema = z.enum(["admin", "manager", "measurer"]);
export const uuidSchema = z.uuid();

const fullName = z.string().trim().min(2, "Укажите имя и фамилию").max(120);

const optionalPhone = z
  .string()
  .trim()
  .max(40)
  .optional()
  .transform((v, ctx) => {
    if (!v) return null;
    const e164 = normalizePhone(v);
    if (!e164) {
      ctx.addIssue({ code: "custom", message: "Проверьте номер телефона" });
      return z.NEVER;
    }
    return e164;
  });

export const createUserSchema = z.strictObject({
  email: emailSchema,
  fullName,
  role: roleSchema,
  phone: optionalPhone,
});

export const setRoleSchema = z.strictObject({ userId: uuidSchema, role: roleSchema, version: z.int().positive() });
export const setTeamSchema = z.strictObject({ userId: uuidSchema, team: z.enum(["sales", "workshop"]) });
export const setAutoAssignSchema = z.strictObject({ userId: uuidSchema, autoAssign: z.boolean() });
export const setCanReversePaymentsSchema = z.strictObject({ userId: uuidSchema, canReversePayments: z.boolean() });
/** Галочки «Видит все карточки Цеха / Продаж»: какая воронка и включить ли. */
export const setPipelineAccessSchema = z.strictObject({ userId: uuidSchema, pipeline: z.enum(["workshop", "sales"]), on: z.boolean() });
export const setActiveSchema = z.strictObject({ userId: uuidSchema, active: z.boolean() });
/** Передать все открытые сделки сотрудника другому (уход, больничный). */
export const transferDealsSchema = z.strictObject({ fromId: uuidSchema, toId: uuidSchema });
export const resetPasswordSchema = z.strictObject({ userId: uuidSchema });

// ── «Не заявки»: телефоны сотрудников и номера, с которых входящие не становятся заявками ──
export const setUserPhoneSchema = z.strictObject({ userId: uuidSchema, phone: optionalPhone });
export const addIgnoredPhoneSchema = z.strictObject({
  phone: optionalPhone.refine((v) => Boolean(v), "Введите номер телефона"),
  label: text(120).min(1, "Подпишите номер — например, «Поставщик фурнитуры»"),
});
export const removeIgnoredPhoneSchema = z.strictObject({ id: uuidSchema });
