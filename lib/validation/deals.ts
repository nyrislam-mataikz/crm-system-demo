import { z } from "zod";
import { wishDoor, wishQty } from "@/lib/domain/door-wishes";
import { EXTRA_DESCRIPTION_MAX, EXTRA_KINDS } from "@/lib/domain/extra-orders";
import { ORDER_SUMMARY_MAX } from "@/lib/domain/order-summary";
import {
  isoDate,
  optionalInt,
  optionalMoney,
  optionalPhone,
  optionalText,
  pastOrTodayDate,
  percent,
  positiveMoney,
  requiredText,
  text,
  time,
  uuid,
  version,
} from "./common";

export const SOURCE_CHANNELS = [
  "whatsapp",
  "whatsapp_ad",
  "instagram",
  "facebook",
  "website",
  "phone",
  "walk_in",
  "referral",
  "amo_import",
  "manual",
  "other",
] as const;

export const createDealSchema = z
  .strictObject({
    contactId: uuid.optional(),
    contactName: optionalText(120),
    contactPhone: optionalPhone,
    title: optionalText(160),
    amount: optionalMoney,
    city: optionalText(80),
    address: optionalText(500),
    ownerId: uuid.nullable().optional(),
    stageCode: z.enum(["new", "consult", "awaiting_prepayment"]).default("new"),
    source: z.enum(["whatsapp", "instagram", "facebook", "website", "phone", "walk_in", "referral", "manual", "other"]).default("manual"),
  })
  .refine((v) => v.contactId || v.contactName || v.contactPhone, { message: "Укажите имя или телефон клиента", path: ["contactName"] });

/** Правка сделки и полей шапки бланка. Только перечисленные поля — ничего лишнего в базу не попадёт. */
export const updateDealSchema = z.strictObject({
  dealId: uuid,
  version,
  title: optionalText(160),
  amount: optionalMoney,
  prepaymentPercent: percent.optional(),
  city: optionalText(80),
  address: optionalText(500),
  doorsCount: optionalInt(1, 500, "Кол-во дверей — от 1 до 500"),
  productionTermDays: optionalInt(1, 365, "Срок изготовления — от 1 до 365 дней"),
  installationRequired: z.boolean().nullable().optional(),
  productionDueOn: isoDate.nullable().optional(),
  comment: optionalText(2000),
  /** сумма коммерческого предложения: только больше нуля (очистить нельзя — по ней стоит этап «Коммерческое отправлено») */
  offerAmount: positiveMoney.optional(),
  /** что заказал клиент — коротко, для карточки на доске цеха */
  orderSummary: optionalText(ORDER_SUMMARY_MAX),
});

/** Шапка карточки: имя клиента, название сделки, номер договора (можно и после закрытия сделки). */
export const updateDealCardSchema = z.strictObject({
  dealId: uuid,
  version,
  contactName: text(120),
  title: text(160),
  contractNumber: optionalText(60),
});

export const dealFileNoteSchema = z.strictObject({
  fileId: uuid,
  version,
  note: optionalText(500),
});

export const deleteDealFileSchema = z.strictObject({ fileId: uuid });

/** Доп. заказ сделки: вид, описание, сумма по желанию (пустая — «сумма не известна»). */
export const addExtraOrderSchema = z.strictObject({
  dealId: uuid,
  kind: z.enum(EXTRA_KINDS),
  description: requiredText(EXTRA_DESCRIPTION_MAX, "Опишите доп. заказ"),
  amount: optionalMoney,
});
export const updateExtraOrderSchema = z.strictObject({
  orderId: uuid,
  version,
  kind: z.enum(EXTRA_KINDS),
  description: requiredText(EXTRA_DESCRIPTION_MAX, "Опишите доп. заказ"),
  amount: optionalMoney,
});
export const deleteExtraOrderSchema = z.strictObject({ orderId: uuid });

export const addDoorWishSchema = z.strictObject({ dealId: uuid, qty: wishQty, door: wishDoor });
export const updateDoorWishSchema = z.strictObject({ wishId: uuid, version, qty: wishQty, door: wishDoor });
export const deleteDoorWishSchema = z.strictObject({ wishId: uuid });

export const moveStageSchema = z.strictObject({
  dealId: uuid,
  toStageId: uuid,
  version,
  lostReasonId: uuid.optional(),
  lostComment: optionalText(1000),
  /** сумма КП — при переносе в «Коммерческое отправлено» (без неё база этап не поставит) */
  offerAmount: positiveMoney.optional(),
});

export const takeDealSchema = z.strictObject({ dealId: uuid });
export const reassignDealSchema = z.strictObject({ dealId: uuid, ownerId: uuid.nullable(), version });
export const archiveDealSchema = z.strictObject({ dealId: uuid, version });

export const addNoteSchema = z.strictObject({ dealId: uuid, body: requiredText(10000, "Напишите текст заметки") });
export const editNoteSchema = z.strictObject({ noteId: uuid, body: requiredText(10000, "Напишите текст заметки") });

export const createTaskSchema = z.strictObject({
  dealId: uuid.optional(),
  assigneeId: uuid,
  kind: z.enum(["call", "meeting", "follow_up", "other"]).default("other"),
  title: requiredText(200, "Что нужно сделать?"),
  description: optionalText(2000),
  dueDate: isoDate,
  dueTime: time.default("10:00"),
});

// ── Массовые действия руководителя («Выбрать» в «Сделках») ──
/** Сколько сделок можно выбрать за раз. */
export const BULK_MAX = 300;
const dealIds = z.array(uuid).min(1, "Выберите сделки").max(BULK_MAX, `Не больше ${BULK_MAX} сделок за раз`);
export const bulkReassignSchema = z.strictObject({ dealIds, ownerId: uuid });
export const bulkMoveStageSchema = z.strictObject({ dealIds, toStageId: uuid, lostReasonId: uuid.optional(), lostComment: optionalText(1000) });
export const bulkAddTaskSchema = z.strictObject({
  dealIds,
  /** null — каждому ответственному своей сделки */
  assigneeId: uuid.nullable(),
  kind: z.enum(["call", "meeting", "follow_up", "other"]).default("follow_up"),
  title: requiredText(200, "Что нужно сделать?"),
  dueDate: isoDate,
  dueTime: time.default("10:00"),
});

export const completeTaskSchema = z.strictObject({ taskId: uuid, version, result: optionalText(2000) });
export const taskIdSchema = z.strictObject({ taskId: uuid, version });

export const recordPaymentSchema = z.strictObject({
  dealId: uuid,
  kind: z.enum(["prepayment", "balance"]),
  amount: positiveMoney,
  method: z.enum(["cash", "kaspi", "card", "bank_transfer", "other"]),
  paidOn: pastOrTodayDate,
  comment: optionalText(500),
  idempotencyKey: uuid,
});

export const reversePaymentSchema = z.strictObject({
  paymentId: uuid,
  reason: text(500).min(5, "Укажите причину (от 5 символов)"),
  idempotencyKey: uuid,
});
