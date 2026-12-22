import { z } from "zod";
import { bizToday, isIsoDate } from "@/lib/domain/dates";
import { normalizeMoney } from "@/lib/domain/money";
import { normalizePhone } from "@/lib/domain/phone";

// Общие элементы схем ввода.
// ВАЖНО для частичных правок: поле, которого НЕТ во входе (undefined), остаётся undefined — «не трогать»;
// пустая строка/null — «очистить» (null). Иначе правка одного блока стирала бы остальные поля.

/** Запрещаем управляющие символы (кроме перевода строки и табуляции) — защита от мусора в данных и логах. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Не больше ${max} символов`)
    .refine((v) => !CONTROL.test(v) && v.isWellFormed(), "Недопустимые символы");

export const optionalText = (max: number) =>
  text(max)
    .optional()
    .nullable()
    .transform((v) => (v === undefined ? undefined : v ? v : null));

export const requiredText = (max: number, message = "Заполните поле") => text(max).min(1, message);

export const uuid = z.uuid("Некорректный идентификатор");

export const optionalPhone = z
  .string()
  .trim()
  .max(40)
  .optional()
  .nullable()
  .transform((v, ctx) => {
    if (v === undefined) return undefined;
    if (!v) return null;
    const e164 = normalizePhone(v);
    if (!e164) {
      ctx.addIssue({ code: "custom", message: "Проверьте номер телефона" });
      return z.NEVER;
    }
    return e164;
  });

/** Сумма в тенге строкой («1250000.50»): без float на всём пути до базы. */
export const optionalMoney = z
  .string()
  .trim()
  .max(20)
  .optional()
  .nullable()
  .transform((v, ctx) => {
    if (v === undefined) return undefined;
    if (!v) return null;
    const m = normalizeMoney(v);
    if (m === null || m.startsWith("-")) {
      ctx.addIssue({ code: "custom", message: "Проверьте сумму" });
      return z.NEVER;
    }
    return m;
  });

export const positiveMoney = z
  .string()
  .trim()
  .max(20)
  .transform((v, ctx) => {
    const m = normalizeMoney(v);
    if (m === null || m.startsWith("-") || m === "0.00") {
      ctx.addIssue({ code: "custom", message: "Сумма должна быть больше нуля" });
      return z.NEVER;
    }
    return m;
  });

export const percent = z
  .string()
  .trim()
  .regex(/^\d{1,3}(\.\d{1,2})?$/, "Процент от 0 до 100")
  .refine((v) => Number(v) >= 0 && Number(v) <= 100, "Процент от 0 до 100");

export const isoDate = z.string().refine(isIsoDate, "Некорректная дата");

export const pastOrTodayDate = isoDate.refine((v) => v <= bizToday(), "Дата не может быть в будущем");

export const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Время в формате ЧЧ:ММ");

export const optionalInt = (min: number, max: number, message: string) =>
  z
    .union([z.number(), z.string()])
    .optional()
    .nullable()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      if (v === null || v === "") return null;
      const n = typeof v === "number" ? v : Number(v);
      if (!Number.isInteger(n) || n < min || n > max) {
        ctx.addIssue({ code: "custom", message });
        return z.NEVER;
      }
      return n;
    });

export const version = z.int().positive();
