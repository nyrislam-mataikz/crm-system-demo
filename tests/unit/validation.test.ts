import { describe, expect, it } from "vitest";
import { addDays, bizToday } from "@/lib/domain/dates";
import { updateSettingsSchema } from "@/lib/validation/admin";
import { createDealSchema, moveStageSchema, recordPaymentSchema, updateDealSchema } from "@/lib/validation/deals";
import { createUserSchema } from "@/lib/validation/users";

const DEAL = "11111111-1111-4111-8111-111111111111";
const KEY = "22222222-2222-4222-8222-222222222222";

describe("защита от лишних полей (mass assignment)", () => {
  it("updateDeal не принимает owner_id/status и прочие поля", () => {
    expect(updateDealSchema.safeParse({ dealId: DEAL, version: 1, status: "won" }).success).toBe(false);
    expect(updateDealSchema.safeParse({ dealId: DEAL, version: 1, owner_id: DEAL }).success).toBe(false);
  });
  it("createUser не принимает лишнего (роль только из списка)", () => {
    expect(createUserSchema.safeParse({ email: "a@b.kz", fullName: "Имя Фамилия", role: "superadmin" }).success).toBe(false);
    expect(createUserSchema.safeParse({ email: "a@b.kz", fullName: "Имя Фамилия", role: "manager", isAdmin: true }).success).toBe(false);
  });
});

describe("сделка", () => {
  it("создание: телефон в E.164, сумма строкой", () => {
    const r = createDealSchema.parse({ contactName: "Айгерим", contactPhone: "8 701 123 45 67", amount: "900000" });
    expect(r.contactPhone).toBe("+77011234567");
    expect(r.amount).toBe("900000.00");
    expect(r.stageCode).toBe("new");
  });
  it("создание без имени и телефона — ошибка", () => {
    expect(createDealSchema.safeParse({ title: "Двери" }).success).toBe(false);
  });
  it("создание сразу в защищённом этапе запрещено", () => {
    expect(createDealSchema.safeParse({ contactName: "А", stageCode: "prepaid" }).success).toBe(false);
  });
  it("шапка бланка: кол-во дверей и срок — в пределах", () => {
    expect(updateDealSchema.parse({ dealId: DEAL, version: 1, doorsCount: "3", productionTermDays: "25" })).toMatchObject({ doorsCount: 3, productionTermDays: 25 });
    expect(updateDealSchema.safeParse({ dealId: DEAL, version: 1, doorsCount: "0" }).success).toBe(false);
    expect(updateDealSchema.safeParse({ dealId: DEAL, version: 1, productionTermDays: "1000" }).success).toBe(false);
    expect(updateDealSchema.parse({ dealId: DEAL, version: 1, doorsCount: "" }).doorsCount).toBeNull();
  });
  it("частичная правка не трогает поля, которых нет во входе (регрессия: шапка бланка стирала сумму)", () => {
    const r = updateDealSchema.parse({ dealId: DEAL, version: 1, city: "Алматы", address: "ул. Абая 1", doorsCount: "2" });
    expect(r.title).toBeUndefined();
    expect(r.amount).toBeUndefined();
    expect(r.prepaymentPercent).toBeUndefined();
    expect(r.productionTermDays).toBeUndefined();
    // а пустая строка — это явная очистка
    expect(updateDealSchema.parse({ dealId: DEAL, version: 1, title: "", amount: "" })).toMatchObject({ title: null, amount: null });
  });
  it("управляющие символы в тексте отклоняются", () => {
    expect(updateDealSchema.safeParse({ dealId: DEAL, version: 1, address: "ул.\u0000Абая" }).success).toBe(false);
  });
  it("отказ: причина — uuid", () => {
    expect(moveStageSchema.safeParse({ dealId: DEAL, toStageId: DEAL, version: 1, lostReasonId: "дорого" }).success).toBe(false);
  });
});

describe("оплата", () => {
  const base = { dealId: DEAL, kind: "prepayment", amount: "630000", method: "kaspi", paidOn: bizToday(), idempotencyKey: KEY };
  it("корректная", () => {
    expect(recordPaymentSchema.parse(base).amount).toBe("630000.00");
  });
  it("будущая дата, ноль, минус, лишние знаки — отклоняются", () => {
    expect(recordPaymentSchema.safeParse({ ...base, paidOn: addDays(bizToday(), 1) }).success).toBe(false);
    expect(recordPaymentSchema.safeParse({ ...base, amount: "0" }).success).toBe(false);
    expect(recordPaymentSchema.safeParse({ ...base, amount: "-5" }).success).toBe(false);
    expect(recordPaymentSchema.safeParse({ ...base, amount: "1.005" }).success).toBe(false);
  });
  it("возврат и сторно через эту форму не вносятся", () => {
    expect(recordPaymentSchema.safeParse({ ...base, kind: "refund" }).success).toBe(false);
    expect(recordPaymentSchema.safeParse({ ...base, kind: "reversal" }).success).toBe(false);
  });
});

describe("настройки", () => {
  const ok = {
    version: 1,
    measurementSlaDays: 3,
    defaultPrepaymentPercent: "70",
    workStart: "09:00",
    workEnd: "19:00",
    quietStart: "21:00",
    quietEnd: "08:00",
    workDays: [1, 2, 3, 4, 5, 6],
    autoClaimOnReply: true,
    autoAssignLeads: true,
    tgMeasurerDetails: false,
    minMeasurementPhotos: 1,
    newLeadTg: "all_managers",
    shiftGraceMinutes: 30,
    lateLeadShare: 50,
  };
  it("корректные", () => {
    expect(updateSettingsSchema.safeParse(ok).success).toBe(true);
  });
  it("срок 0 дней, процент 120, конец дня раньше начала — ошибки", () => {
    expect(updateSettingsSchema.safeParse({ ...ok, measurementSlaDays: 0 }).success).toBe(false);
    expect(updateSettingsSchema.safeParse({ ...ok, defaultPrepaymentPercent: "120" }).success).toBe(false);
    expect(updateSettingsSchema.safeParse({ ...ok, workEnd: "08:00" }).success).toBe(false);
  });
  it("опоздавшим: доля 10–100%, ожидание 0–180 минут", () => {
    expect(updateSettingsSchema.safeParse({ ...ok, lateLeadShare: 5 }).success).toBe(false);
    expect(updateSettingsSchema.safeParse({ ...ok, lateLeadShare: 101 }).success).toBe(false);
    expect(updateSettingsSchema.safeParse({ ...ok, shiftGraceMinutes: 181 }).success).toBe(false);
    expect(updateSettingsSchema.safeParse({ ...ok, shiftGraceMinutes: 0, lateLeadShare: 100 }).success).toBe(true);
  });
});
