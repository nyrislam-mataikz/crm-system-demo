import { z } from "zod";

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const loginSchema = z.strictObject({
  email: emailSchema,
  // bcrypt учитывает только первые 72 байта — длиннее не принимаем
  password: z.string().min(1).max(72),
  next: z.string().max(300).optional(),
});

export const passwordSchema = z
  .string()
  .min(10, "Минимум 10 символов")
  .max(72, "Максимум 72 символа")
  .regex(/[A-Za-zА-Яа-яЁё]/, "Нужна хотя бы одна буква")
  .regex(/\d/, "Нужна хотя бы одна цифра");

export const totpCodeSchema = z.string().trim().regex(/^\d{6}$/, "Код — 6 цифр");

export const changePasswordSchema = z
  .strictObject({
    current: z.string().min(1).max(72),
    next: passwordSchema,
    confirm: z.string().max(72),
  })
  .refine((v) => v.next === v.confirm, { message: "Пароли не совпадают", path: ["confirm"] });
