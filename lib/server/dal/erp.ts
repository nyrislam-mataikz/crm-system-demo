import "server-only";
import { z } from "zod";
import { monthEnd, monthStart, PLAN_METRICS, type DoorKind, type MonthKey, type PlanMetric, type Tier } from "@/lib/domain/erp";
import { canAdmin, seesMoney } from "@/lib/domain/policy";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { forbidden, mapDbError } from "../errors";
import { createUserClient } from "../supabase/user";

// ERP: чтение от имени сотрудника (RLS: менеджер — только своё). Считает база (rpt_erp_*), здесь — разбор ответа в DTO.
// Суммы приходят числами из jsonb — только для показа (в базу деньги идут строками, см. lib/domain/money.ts).

const num = z.coerce.number();
const isoDay = z.string().transform((v) => v.slice(0, 10));

async function rpc<T>(fn: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  const db = await createUserClient();
  const { data, error } = await db.rpc(fn, args);
  if (error) throw mapDbError(error);
  return schema.parse(data);
}

// ── Планы и прогресс ──

const tierSchema = z.object({ threshold_percent: num, reward_kind: z.enum(["fixed", "percent"]), reward_value: num });

const tierProgressSchema = tierSchema.extend({ target_value: num, bonus: num, reached: z.boolean() });

const planProgressSchema = z.object({
  id: z.uuid(),
  metric: z.enum(PLAN_METRICS),
  door_kind: z.enum(["veneer", "pvc", "primer", "paint", "mirror", "bamboo"]).nullable(),
  target: num,
  title: z.string().nullable(),
  version: z.number().int(),
  /** доля в общем плане (team_target — вся цель); у своего плана — false */
  shared: z.boolean().optional().default(false),
  team_target: num.nullable().optional(),
  achieved: num,
  percent: num,
  reached: z.object({ threshold_percent: num.optional(), reward_kind: z.enum(["fixed", "percent"]).optional(), reward_value: num.optional(), bonus: num }),
  tiers: z.array(tierProgressSchema),
});
export type PlanProgress = z.infer<typeof planProgressSchema>;

const payslipCalcSchema = z.object({
  employee_id: z.uuid(),
  has_compensation: z.boolean(),
  base_salary: num,
  commission_percent: num,
  commission_basis: z.enum(["payments", "revenue_won"]),
  commission_base_amount: num,
  commission: num,
  kpi_bonus: num,
  advances_outstanding: num,
  advance_deducted: num,
  advance_carry: num,
  total: num,
  /** начислено до удержания аванса (стоимость труда) */
  gross: num,
  plans: z.array(planProgressSchema),
});
export type PayslipCalc = z.infer<typeof payslipCalcSchema>;

/** Закрытый расчётный лист — снимок: суммы, процент и его база, планы на момент закрытия. */
const payslipSnapshotSchema = z.object({
  id: z.uuid(),
  base_salary: num,
  commission: num,
  kpi_bonus: num,
  commission_percent: num,
  commission_basis: z.enum(["payments", "revenue_won"]),
  commission_base_amount: num,
  advances_outstanding: num,
  advance_deducted: num,
  total: num,
  closed_at: z.string(),
  plans: z.array(planProgressSchema),
});
export type PayslipSnapshot = z.infer<typeof payslipSnapshotSchema>;

const myPlanSchema = payslipCalcSchema.extend({ payslip: payslipSnapshotSchema.nullable() });
export type MyPlan = z.infer<typeof myPlanSchema>;

/** «Мой план»: планы и расчёт текущего сотрудника за месяц (RLS: только свои). */
export async function myPlan(user: SessionUser, month: MonthKey): Promise<MyPlan> {
  assertStaff(user);
  if (!seesMoney(user)) throw forbidden();
  return rpc("rpt_erp_my_plan", { p_month: monthStart(month) }, myPlanSchema);
}

const kpiSchema = z.array(z.object({ id: z.uuid(), name: z.string(), active: z.boolean(), role: z.string(), plans: z.array(planProgressSchema) }));
export type KpiRow = z.infer<typeof kpiSchema>[number];

/** KPI команды за месяц (руководитель). */
export async function kpiReport(user: SessionUser, month: MonthKey): Promise<KpiRow[]> {
  if (!canAdmin(user)) throw forbidden();
  return rpc("rpt_erp_kpi", { p_month: monthStart(month) }, kpiSchema);
}

const teamPlansSchema = z.array(
  z.object({
    id: z.uuid(),
    metric: z.enum(PLAN_METRICS),
    target: num,
    title: z.string().nullable(),
    version: z.number().int(),
    tiers: z.array(tierSchema),
    achieved: num,
    percent: num,
    members: z.array(z.object({ id: z.uuid(), name: z.string(), active: z.boolean().optional(), target: num.nullable(), own: z.boolean() })),
  }),
);
export type TeamPlan = z.infer<typeof teamPlansSchema>[number];

/** Общие планы лидов за месяц (руководитель): цель, итог по компании, доля каждого менеджера. */
export async function teamPlans(user: SessionUser, month: MonthKey): Promise<TeamPlan[]> {
  if (!canAdmin(user)) throw forbidden();
  return rpc("rpt_erp_team_plans", { p_month: monthStart(month) }, teamPlansSchema);
}

// ── Зарплата ──

const payrollSchema = z.array(
  z.object({
    id: z.uuid(),
    name: z.string(),
    active: z.boolean(),
    /** день отключения (Алматы): сотрудник виден в «Зарплате» за этот месяц и раньше */
    deactivated_on: isoDay.nullable().optional(),
    role: z.enum(["admin", "manager", "measurer"]),
    team: z.enum(["sales", "workshop"]),
    calc: payslipCalcSchema,
    payslip: payslipSnapshotSchema.nullable(),
    compensation: z
      .object({ id: z.uuid(), effective_from: isoDay, base_salary: num, commission_percent: num, commission_basis: z.enum(["payments", "revenue_won"]), note: z.string().nullable(), version: z.number().int() })
      .nullable(),
    advances: z.array(z.object({ id: z.uuid(), paid_on: isoDay, amount: num, comment: z.string().nullable(), reverses: z.uuid().nullable(), reversed: z.boolean() })),
  }),
);
export type PayrollRow = z.infer<typeof payrollSchema>[number];

export async function payrollReport(user: SessionUser, month: MonthKey): Promise<PayrollRow[]> {
  if (!canAdmin(user)) throw forbidden();
  return rpc("rpt_erp_payroll", { p_month: monthStart(month) }, payrollSchema);
}

// ── Финансы ──

const financeSchema = z.object({
  revenue_won: num,
  deals_won: num,
  doors_sold: num,
  doors_produced: num,
  payments: num,
  expenses: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string(), place: z.enum(["office", "workshop"]).nullable(), kind: z.enum(["rent", "utilities", "other"]), sum: num })),
  payroll: z.object({ closed: num, closed_count: num, estimated: num, open_months: num }),
  managers: z.array(z.object({ id: z.uuid(), name: z.string(), revenue_won: num, deals_won: num, payments: num })),
  months: z.array(z.object({ month: isoDay, revenue_won: num, payments: num, expenses: num, payroll: num })),
});
export type FinanceReport = z.infer<typeof financeSchema>;

export async function financeReport(user: SessionUser, from: string, to: string): Promise<FinanceReport> {
  if (!canAdmin(user)) throw forbidden();
  return rpc("rpt_erp_finance", { p_from: from, p_to: to }, financeSchema);
}

// ── Расшифровка цифр ──

const kindEnum = z.enum(["prepayment", "balance", "refund", "reversal"]);
const methodEnum = z.enum(["cash", "kaspi", "card", "bank_transfer", "other"]);
const dealRef = { number: num, client: z.string().nullable(), owner: z.string().nullable() };
/** у кого сделка сейчас, если её передали (строка засчитана тому, кто вёл сделку тогда) */
const ownerNow = { owner_now: z.string().nullable().optional() };

const breakdownSchema = z.object({
  employee: z.object({ id: z.uuid(), name: z.string(), role: z.string(), team: z.string(), active: z.boolean() }).nullable(),
  limit: num,
  won: z.object({
    count: num,
    amount: num,
    doors: num,
    no_amount: num,
    rows: z.array(z.object({ ...dealRef, ...ownerNow, title: z.string().nullable(), date: isoDay, amount: num.nullable(), doors: num, by_kind: z.record(z.string(), num) })),
  }),
  cash: z.object({
    count: num,
    total: num,
    incoming: num,
    refunds: num,
    rows: z.array(z.object({ ...dealRef, ...ownerNow, id: z.uuid(), date: isoDay, kind: kindEnum, method: methodEnum, amount: num })),
  }),
  excluded: z.object({
    count: num,
    rows: z.array(
      z.object({ ...dealRef, id: z.uuid(), date: isoDay, kind: kindEnum, amount: num, reverses_paid_on: isoDay.nullable(), reversed_on: isoDay.nullable(), reason: z.string().nullable() }),
    ),
  }),
  leads: z.object({ count: num, rows: z.array(z.object({ number: num.nullable(), client: z.string().nullable(), owner: z.string().nullable(), date: isoDay, time: z.string(), via: z.string() })) }),
  prepaid: z.object({ count: num, rows: z.array(z.object({ ...dealRef, ...ownerNow, date: isoDay, net: num })) }),
});
export type Breakdown = z.infer<typeof breakdownSchema>;

/** Расшифровка цифр за период: из каких сделок, оплат и заявок они сложились (руководитель). employeeId null — вся компания. */
export async function breakdown(user: SessionUser, employeeId: string | null, from: string, to: string): Promise<Breakdown> {
  if (!canAdmin(user)) throw forbidden();
  return rpc("rpt_erp_breakdown", { p_employee: employeeId, p_from: from, p_to: to }, breakdownSchema);
}

// ── Цех ──

const workshopSchema = z.object({
  done_stage: z.string(),
  produced: num,
  launched: num,
  in_production: num,
  plan: z.object({ id: z.uuid(), target: num, title: z.string().nullable(), version: z.number().int(), percent: num }).nullable(),
  machines: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      note: z.string().nullable(),
      version: z.number().int(),
      parts: z.array(
        z.object({
          id: z.uuid(),
          name: z.string(),
          note: z.string().nullable(),
          resource_kind: z.enum(["doors", "days"]),
          resource_total: num,
          installed_on: isoDay,
          version: z.number().int(),
          used: num,
          due_on: isoDay.nullable(),
        }),
      ),
      events: z.array(z.object({ id: num, part_id: z.uuid().nullable(), kind: z.enum(["installed", "serviced", "replaced", "note"]), occurred_on: isoDay, note: z.string().nullable(), actor: z.string().nullable() })),
    }),
  ),
});
export type WorkshopReport = z.infer<typeof workshopSchema>;
export type MachineDTO = WorkshopReport["machines"][number];
export type PartDTO = MachineDTO["parts"][number];

/** Цех видят руководитель и сотрудники цеха (RLS станков и плана цеха). */
export async function workshopReport(user: SessionUser, month: MonthKey): Promise<WorkshopReport> {
  assertStaff(user);
  if (user.role !== "admin" && user.team !== "workshop") throw forbidden();
  return rpc("rpt_erp_workshop", { p_month: monthStart(month) }, workshopSchema);
}

// ── Расходы ──

export type ExpenseCategoryDTO = { id: string; code: string; name: string; place: "office" | "workshop" | null; kind: "rent" | "utilities" | "other" };

export async function listExpenseCategories(user: SessionUser): Promise<ExpenseCategoryDTO[]> {
  if (!canAdmin(user)) throw forbidden();
  const db = await createUserClient();
  const { data, error } = await db.from("erp_expense_categories").select("id, code, name, place, kind").is("archived_at", null).order("sort");
  if (error) throw mapDbError(error);
  return z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string(), place: z.enum(["office", "workshop"]).nullable(), kind: z.enum(["rent", "utilities", "other"]) })).parse(data ?? []);
}

export type ExpenseDTO = {
  id: string;
  categoryId: string;
  categoryName: string;
  spentOn: string;
  /** сумма строкой «125000.00» — как в базе */
  amount: string;
  comment: string | null;
  createdBy: string | null;
  version: number;
};

const expenseRow = z.object({
  id: z.uuid(),
  category_id: z.uuid(),
  spent_on: z.string(),
  amount: z.string(),
  comment: z.string().nullable(),
  version: z.number().int(),
  category: z.object({ name: z.string() }),
  author: z.object({ full_name: z.string() }).nullable(),
});

/** Расходы месяца (не аннулированные), новые сверху. */
export async function listExpenses(user: SessionUser, month: MonthKey): Promise<ExpenseDTO[]> {
  if (!canAdmin(user)) throw forbidden();
  const db = await createUserClient();
  const { data, error } = await db
    .from("erp_expenses")
    .select("id, category_id, spent_on, amount::text, comment, version, category:erp_expense_categories(name), author:profiles!erp_expenses_created_by_fkey(full_name)")
    .is("voided_at", null)
    .gte("spent_on", monthStart(month))
    .lte("spent_on", monthEnd(month))
    .order("spent_on", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) throw mapDbError(error);
  return z
    .array(expenseRow)
    .parse(data ?? [])
    .map((r) => ({ id: r.id, categoryId: r.category_id, categoryName: r.category.name, spentOn: r.spent_on, amount: r.amount, comment: r.comment, createdBy: r.author?.full_name ?? null, version: r.version }));
}

// ── Справочники для форм ──

export type EmployeeOption = { id: string; name: string; team: "sales" | "workshop"; role: "admin" | "manager" };

/** Сотрудники (руководитель и менеджеры) для выбора в планах и зарплате. */
export async function listEmployees(user: SessionUser): Promise<EmployeeOption[]> {
  if (!canAdmin(user)) throw forbidden();
  const db = await createUserClient();
  const { data, error } = await db.from("profiles").select("id, full_name, role, team, active").in("role", ["admin", "manager"]).eq("active", true).order("full_name");
  if (error) throw mapDbError(error);
  return z
    .array(z.object({ id: z.uuid(), full_name: z.string(), role: z.enum(["admin", "manager"]), team: z.enum(["sales", "workshop"]) }))
    .parse(data ?? [])
    .map((p) => ({ id: p.id, name: p.full_name, role: p.role, team: p.team }));
}

/** Этапы всех воронок — выбрать, какой этап считать «изготовлено». */
export async function listStageOptions(user: SessionUser): Promise<{ code: string; label: string }[]> {
  if (!canAdmin(user)) throw forbidden();
  const db = await createUserClient();
  const { data, error } = await db.from("pipeline_stages").select("code, name, sort, pipeline:pipelines(name, sort)").is("archived_at", null).not("code", "is", null).limit(200);
  if (error) throw mapDbError(error);
  const rows = z.array(z.object({ code: z.string(), name: z.string(), sort: z.number(), pipeline: z.object({ name: z.string(), sort: z.number().nullable() }) })).parse(data ?? []);
  const seen = new Set<string>();
  return rows
    .sort((a, b) => (a.pipeline.sort ?? 0) - (b.pipeline.sort ?? 0) || a.sort - b.sort)
    .filter((r) => (seen.has(r.code) ? false : (seen.add(r.code), true)))
    .map((r) => ({ code: r.code, label: `${r.pipeline.name}: ${r.name}` }));
}

export type { DoorKind, PlanMetric, Tier };
