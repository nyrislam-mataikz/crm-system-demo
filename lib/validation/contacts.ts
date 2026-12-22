import { z } from "zod";
import { optionalPhone, optionalText, text, uuid, version } from "./common";

export const updateContactSchema = z.strictObject({
  contactId: uuid,
  version,
  fullName: text(120),
  phone: optionalPhone,
  city: optionalText(80),
  address: optionalText(500),
  companyName: optionalText(160),
  email: z
    .string()
    .trim()
    .max(254)
    .optional()
    .nullable()
    .transform((v) => (v ? v.toLowerCase() : null))
    .pipe(z.email("Проверьте почту").nullable()),
  note: optionalText(2000),
});

export const searchSchema = z.strictObject({ q: text(64).min(2, "Минимум 2 символа") });
