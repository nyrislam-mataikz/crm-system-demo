import { z } from "zod";
import { normalizeMoney, toTiyn } from "@/lib/domain/money";
import {
  DOOR_KIT,
  DOOR_OPTIONS,
  QUOTE_CLIENT_MAX,
  QUOTE_COATINGS,
  QUOTE_DETAIL_MAX,
  QUOTE_LINES_MAX,
  QUOTE_NAME_MAX,
  QUOTE_NOTES_MAX,
  QUOTE_OBJECT_MAX,
  QUOTE_PRICE_MAX_TIYN,
  QUOTE_QTY_MAX,
  QUOTE_SIZE_MAX,
  QUOTE_TOTAL_MAX_TIYN,
  QUOTE_UNITS,
} from "@/lib/domain/quotes";
import { isoDate, optionalText, percent, requiredText, text, uuid, version } from "./common";

// Схемы входа Server Actions КП: z.strictObject — лишние поля отклоняются.

/** Цена позиции: ≥ 0, до 2 знаков (менеджер может вписать свою — это допустимо по замыслу КП). */
export const linePrice = z
  .string()
  .trim()
  .max(20)
  .transform((v, ctx) => {
    const m = normalizeMoney(v === "" ? "0" : v);
    if (m === null || m.startsWith("-") || toTiyn(m) >= QUOTE_PRICE_MAX_TIYN) {
      ctx.addIssue({ code: "custom", message: "Проверьте цену" });
      return z.NEVER;
    }
    return m;
  });

const qty = z.int().min(1, "Не меньше 1").max(QUOTE_QTY_MAX, `Не больше ${QUOTE_QTY_MAX}`);
const sizeMm = z.int().min(100, "Размер в мм").max(6000, "Размер в мм").nullable();

export const doorSpecSchema = z.strictObject({
  coating: z.enum(QUOTE_COATINGS),
  leaves: z.union([z.literal(1), z.literal(2), z.literal(4)]),
  widthMm: sizeMm,
  heightMm: sizeMm,
  options: z.array(z.enum(DOOR_OPTIONS)).max(DOOR_OPTIONS.length).transform((a) => [...new Set(a)]),
  hinges: z.union([z.literal(2), z.literal(3), z.literal(4)]),
  room: optionalText(60).transform((v) => v ?? null),
  note: optionalText(QUOTE_SIZE_MAX).transform((v) => v ?? null),
  // комплектация галочками; нет поля — старая дверь (комплектация по покрытию)
  kit: z.array(z.enum(DOOR_KIT)).max(DOOR_KIT.length).transform((a) => [...new Set(a)]).optional(),
});

export const quoteLineSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("door"), spec: doorSpecSchema, qty, price: linePrice, hardware: z.boolean() }),
  z.strictObject({
    kind: z.literal("item"),
    name: requiredText(QUOTE_NAME_MAX, "Название позиции"),
    details: z.array(text(QUOTE_DETAIL_MAX).min(1)).max(6),
    size: optionalText(QUOTE_SIZE_MAX).transform((v) => v ?? null),
    qty,
    unit: z.enum(QUOTE_UNITS),
    price: linePrice,
    code: z.string().regex(/^[a-z0-9_.]{3,60}$/).nullable(),
  }),
]);

export const createQuoteSchema = z
  .strictObject({
    dealId: uuid,
    lines: z.array(quoteLineSchema).min(1, "Добавьте хотя бы одну позицию").max(QUOTE_LINES_MAX, `Не больше ${QUOTE_LINES_MAX} позиций`),
    discountPercent: percent,
    notes: optionalText(QUOTE_NOTES_MAX).transform((v) => v ?? null),
    validUntil: isoDate.nullable(),
    // в КП: имя клиента и объект как вписал менеджер (не передано — из сделки; пусто — без объекта)
    clientName: optionalText(QUOTE_CLIENT_MAX),
    object: optionalText(QUOTE_OBJECT_MAX),
    cover: z.boolean().optional(),
    techSpec: z.boolean().optional(),
  })
  // сумма позиций не зависит от скидки: считаем без неё. Проверка объекта идёт и при ошибках в полях —
  // тогда цены ещё «сырые», и об ошибке уже сказано по самому полю
  .refine(
    (q) => {
      let sum = 0n;
      for (const l of q.lines) {
        try {
          sum += toTiyn(l.price) * BigInt(l.qty);
        } catch {
          return true;
        }
      }
      return sum <= QUOTE_TOTAL_MAX_TIYN;
    },
    { message: "Слишком большая сумма КП", path: ["lines"] },
  );

export const sendQuoteSchema = z.strictObject({ quoteId: uuid, threadId: uuid, clientMsgId: uuid });

export const updatePriceRuleSchema = z.strictObject({
  ruleId: uuid,
  version,
  // отрицательная цена допустима только у опции — это проверяет база (grp = 'option' or price >= 0)
  price: z
    .string()
    .trim()
    .max(20)
    .transform((v, ctx) => {
      const m = normalizeMoney(v === "" ? "0" : v);
      if (m === null || toTiyn(m) >= QUOTE_PRICE_MAX_TIYN || toTiyn(m) <= -QUOTE_PRICE_MAX_TIYN) {
        ctx.addIssue({ code: "custom", message: "Проверьте цену" });
        return z.NEVER;
      }
      return m;
    }),
  label: requiredText(120, "Название"),
  active: z.boolean(),
});

