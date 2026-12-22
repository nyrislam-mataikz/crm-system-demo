import { z } from "zod";
import { DOOR_KINDS, EMPLOYEE_METRICS, isMonthKey, LEAD_METRICS, PLAN_METRICS } from "@/lib/domain/erp";
import { normalizeMoney } from "@/lib/domain/money";
import { isoDate, optionalText, pastOrTodayDate, percent, positiveMoney, requiredText, text, uuid, version } from "./common";

// Схемы входа Server Actions ERP: z.strictObject — лишние поля отклоняются.

export const monthKey = z.string().refine(isMonthKey, "Некорректный месяц");

/** Сумма в тенге ≥ 0 строкой («0» и пусто — ноль). */
const moneyOrZero = z
  .string()
  .trim()
  .max(20)
  .transform((v, ctx) => {
    const m = normalizeMoney(v === "" ? "0" : v);
    if (m === null || m.startsWith("-")) {
      ctx.addIssue({ code: "custom", message: "Проверьте сумму" });
      return z.NEVER;
    }
    return m;
  });

export const tierSchema = z.strictObject({
  threshold_percent: z.number().positive("Порог больше 0").max(1000, "Порог не больше 1000 %"),
  reward_kind: z.enum(["fixed", "percent"]),
  // награда — число из формы (jsonb number); до 1 млрд ₸ и ровно 2 знака, чтобы сумма листа не вышла за numeric(14,2)
  reward_value: z
    .number()
    .min(0, "Награда не меньше 0")
    .max(1_000_000_000, "Награда не больше 1 000 000 000")
    .transform((v) => Math.round(v * 100) / 100),
});

const tiersSchema = z
  .array(tierSchema)
  .max(10, "Не больше 10 ступеней")
  .refine((tiers) => tiers.every((t, i) => i === 0 || t.threshold_percent > tiers[i - 1]!.threshold_percent), "Ступени — по возрастанию порога, без повторов")
  .refine((tiers) => tiers.every((t) => t.reward_kind !== "percent" || t.reward_value <= 100), "Процент не больше 100");

export const createPlanSchema = z.strictObject({
  scope: z.enum(["employee", "workshop", "sales_team"]),
  employeeId: uuid.nullable(),
  month: monthKey,
  metric: z.enum(PLAN_METRICS),
  doorKind: z.enum(DOOR_KINDS).nullable(),
  target: z
    .union([z.number(), z.string()])
    .transform((v, ctx) => {
      const n = typeof v === "number" ? v : Number(String(v).replace(/\s/g, "").replace(",", "."));
      if (!Number.isFinite(n) || n <= 0 || n > 999_999_999_999) {
        ctx.addIssue({ code: "custom", message: "Цель — число больше 0" });
        return z.NEVER;
      }
      return Math.round(n * 100) / 100;
    }),
  title: optionalText(80),
  tiers: tiersSchema,
}).superRefine((v, ctx) => {
  if ((v.scope === "employee") !== (v.employeeId !== null)) ctx.addIssue({ code: "custom", path: ["employeeId"], message: "Выберите сотрудника" });
  if (v.scope === "sales_team" && !LEAD_METRICS.includes(v.metric)) ctx.addIssue({ code: "custom", path: ["metric"], message: "Общий план — только по лидам" });
  if (v.scope === "workshop" && v.metric !== "doors_produced") ctx.addIssue({ code: "custom", path: ["metric"], message: "План цеха — только по изготовленным дверям" });
  if (v.scope === "employee" && !EMPLOYEE_METRICS.includes(v.metric)) ctx.addIssue({ code: "custom", path: ["metric"], message: "Недопустимый показатель" });
  if (v.doorKind && v.metric !== "doors_sold" && v.metric !== "revenue_won") {
    ctx.addIssue({ code: "custom", path: ["doorKind"], message: "Вид дверей — только для проданных дверей и суммы сделок" });
  }
});

export const updatePlanSchema = z.strictObject({
  id: uuid,
  version,
  target: createPlanSchema.shape.target,
  title: optionalText(80),
  tiers: tiersSchema,
});

export const archivePlanSchema = z.strictObject({ id: uuid, version });

export const saveCompensationSchema = z.strictObject({
  employeeId: uuid,
  /** версия записи с той же датой начала (правка); null — новая запись */
  version: version.nullable(),
  effectiveFrom: isoDate,
  baseSalary: moneyOrZero,
  commissionPercent: percent,
  commissionBasis: z.enum(["payments", "revenue_won"]),
  note: optionalText(500),
});

export const addAdvanceSchema = z.strictObject({
  employeeId: uuid,
  paidOn: pastOrTodayDate,
  amount: positiveMoney,
  comment: optionalText(300),
});

export const reverseAdvanceSchema = z.strictObject({ id: uuid, comment: requiredText(300, "Укажите причину сторно") });

export const closePayslipSchema = z.strictObject({ employeeId: uuid, month: monthKey });
export const voidPayslipSchema = z.strictObject({ id: uuid, reason: text(500).min(3, "Причина — хотя бы 3 символа") });

export const addExpenseSchema = z.strictObject({
  categoryId: uuid,
  spentOn: isoDate,
  amount: positiveMoney,
  comment: optionalText(500),
});
export const updateExpenseSchema = z.strictObject({
  id: uuid,
  version,
  categoryId: uuid,
  spentOn: isoDate,
  amount: positiveMoney,
  comment: optionalText(500),
});
export const voidExpenseSchema = z.strictObject({ id: uuid, version, reason: text(500).min(3, "Причина — хотя бы 3 символа") });

export const saveMachineSchema = z.strictObject({
  id: uuid.nullable(),
  version: version.nullable(),
  name: requiredText(80, "Укажите название станка"),
  note: optionalText(1000),
});
export const archiveMachineSchema = z.strictObject({ id: uuid, version });

const resourceTotal = z.int("Ресурс — целое число").min(1, "Ресурс больше 0").max(1_000_000, "Слишком большой ресурс");

export const savePartSchema = z.strictObject({
  id: uuid.nullable(),
  version: version.nullable(),
  machineId: uuid,
  name: requiredText(80, "Укажите название детали"),
  note: optionalText(500),
  resourceKind: z.enum(["doors", "days"]),
  resourceTotal,
  installedOn: pastOrTodayDate,
});
export const archivePartSchema = z.strictObject({ id: uuid, version });

export const servicePartSchema = z.strictObject({
  id: uuid,
  version,
  kind: z.enum(["serviced", "replaced"]),
  occurredOn: pastOrTodayDate,
  note: optionalText(1000),
  newTotal: resourceTotal.nullable(),
});

export const machineNoteSchema = z.strictObject({ machineId: uuid, note: requiredText(1000, "Напишите примечание") });

export const workshopDoneStageSchema = z.strictObject({ version, stageCode: z.string().regex(/^[a-z][a-z_]{1,39}$/, "Выберите этап") });
