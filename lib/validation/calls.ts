import { z } from "zod";
import { normalizePhone } from "@/lib/domain/phone";
import { SIP_EXT_RE, SIP_LOGIN_RE, SIP_SERVER_RE, validSipPassword } from "@/lib/sipuni/sip-lines";
import { uuid } from "./common";

// Ввод для звонков. strictObject: лишние поля — ошибка.

const phone = z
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
  });

export const startCallSchema = z.strictObject({ phone, dealId: uuid.nullable().optional() });

export const saveExtensionSchema = z.strictObject({
  userId: uuid,
  ext: z
    .string()
    .trim()
    .regex(/^(\d{2,6})?$/, "Внутренний номер — от 2 до 6 цифр")
    .transform((v) => v || null),
});

// SIP-номера звонилки (Управление → Телефония). Пробелов в логине и пароле не бывает, поэтому случайные пробелы
// при вставке из кабинета Sipuni убираем.
export const saveSipLineSchema = z.strictObject({
  ext: z.string().trim().regex(SIP_EXT_RE, "Внутренний номер — от 3 до 5 цифр, как в Sipuni (например, 204)"),
  login: z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, ""))
    .pipe(z.string().regex(SIP_LOGIN_RE, "Логин — от 6 до 20 цифр, как в Sipuni (например, 012345100003)")),
  password: z.string().trim().max(64, "Пароль — не длиннее 64 символов").refine(validSipPassword, "Пароль — от 4 до 64 символов без пробелов, «;» и «#»"),
  server: z
    .string()
    .trim()
    .toLowerCase()
    .regex(SIP_SERVER_RE, "Адрес сервера — как в Sipuni, например ats01.kz.sipuni.com")
    .optional(),
});

export const removeSipLineSchema = z.strictObject({ ext: z.string().trim().regex(SIP_EXT_RE, "Внутренний номер — от 3 до 5 цифр") });
