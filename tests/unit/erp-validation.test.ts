import { describe, expect, it } from "vitest";
import { addAdvanceSchema, createPlanSchema, saveCompensationSchema } from "@/lib/validation/erp";

describe("ERP: схемы ввода", () => {
  const base = { scope: "employee" as const, employeeId: "11111111-1111-4111-8111-111111111111", month: "2026-11", metric: "revenue_won" as const, doorKind: null, target: "5000000", title: null, tiers: [] };

  it("план сотрудника: цель — число больше 0, ступени по возрастанию", () => {
    expect(createPlanSchema.safeParse(base).success).toBe(true);
    expect(createPlanSchema.parse({ ...base, target: "1 250 000,50" }).target).toBe(1250000.5);
    expect(createPlanSchema.safeParse({ ...base, target: "0" }).success).toBe(false);
    expect(createPlanSchema.safeParse({ ...base, tiers: [{ threshold_percent: 100, reward_kind: "fixed", reward_value: 1 }, { threshold_percent: 100, reward_kind: "fixed", reward_value: 2 }] }).success).toBe(false);
    expect(createPlanSchema.safeParse({ ...base, tiers: [{ threshold_percent: 100, reward_kind: "percent", reward_value: 150 }] }).success).toBe(false);
    expect(createPlanSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });

  it("план цеха — только изготовленные двери, без сотрудника; сотруднику цеховой показатель нельзя", () => {
    expect(createPlanSchema.safeParse({ ...base, scope: "workshop", employeeId: null, metric: "doors_produced", target: 300 }).success).toBe(true);
    expect(createPlanSchema.safeParse({ ...base, scope: "workshop", employeeId: null, metric: "revenue_won" }).success).toBe(false);
    expect(createPlanSchema.safeParse({ ...base, scope: "workshop", employeeId: null, metric: "doors_produced", doorKind: "veneer", target: 300 }).success).toBe(false);
    expect(createPlanSchema.safeParse({ ...base, metric: "doors_produced" }).success).toBe(false);
    expect(createPlanSchema.safeParse({ ...base, employeeId: null }).success).toBe(false);
  });

  it("общий план — только по лидам и без сотрудника; лиды можно и отдельному менеджеру", () => {
    expect(createPlanSchema.safeParse({ ...base, scope: "sales_team", employeeId: null, metric: "leads_received", target: 500 }).success).toBe(true);
    expect(createPlanSchema.safeParse({ ...base, scope: "sales_team", employeeId: null, metric: "leads_prepaid", target: 120 }).success).toBe(true);
    expect(createPlanSchema.safeParse({ ...base, scope: "sales_team", employeeId: null, metric: "payments", target: 500 }).success).toBe(false);
    expect(createPlanSchema.safeParse({ ...base, scope: "sales_team", metric: "leads_received", target: 500 }).success).toBe(false);
    expect(createPlanSchema.safeParse({ ...base, metric: "leads_received", target: 100 }).success).toBe(true);
  });

  it("вид дверей — только для дверей и суммы сделок", () => {
    expect(createPlanSchema.safeParse({ ...base, metric: "doors_sold", doorKind: "veneer", target: 10 }).success).toBe(true);
    expect(createPlanSchema.safeParse({ ...base, metric: "payments", doorKind: "veneer" }).success).toBe(false);
    expect(createPlanSchema.safeParse({ ...base, metric: "doors_sold", doorKind: "glass" }).success).toBe(false);
  });

  it("оклад и процент: деньги строкой, процент 0–100", () => {
    const ok = saveCompensationSchema.parse({ employeeId: base.employeeId, version: null, effectiveFrom: "2026-11-01", baseSalary: "250000", commissionPercent: "2.5", commissionBasis: "payments", note: null });
    expect(ok.baseSalary).toBe("250000.00");
    expect(saveCompensationSchema.parse({ ...ok, baseSalary: "" }).baseSalary).toBe("0.00");
    expect(saveCompensationSchema.safeParse({ ...ok, commissionPercent: "101" }).success).toBe(false);
    expect(saveCompensationSchema.safeParse({ ...ok, baseSalary: "-1" }).success).toBe(false);
  });

  it("аванс: сумма больше нуля, дата не в будущем", () => {
    expect(addAdvanceSchema.safeParse({ employeeId: base.employeeId, paidOn: "2026-01-10", amount: "50000", comment: null }).success).toBe(true);
    expect(addAdvanceSchema.safeParse({ employeeId: base.employeeId, paidOn: "2026-01-10", amount: "0", comment: null }).success).toBe(false);
    expect(addAdvanceSchema.safeParse({ employeeId: base.employeeId, paidOn: "2099-01-10", amount: "100", comment: null }).success).toBe(false);
  });
});
