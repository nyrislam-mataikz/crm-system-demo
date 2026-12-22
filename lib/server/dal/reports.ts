import "server-only";
import { z } from "zod";
import type { Bucket, Period } from "@/lib/domain/periods";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { mapDbError } from "../errors";
import { createUserClient } from "../supabase/user";
import { CALL_SELECT, parseCalls, type CallDTO } from "./calls";

// Отчёты «Рабочего стола» и «Аналитики». Считает база (функции rpt_*: только чтение, от имени сотрудника — с RLS).
// Кто чьи цифры видит, решает сервер: менеджер — только свои («Мои»), руководитель — все или выбранного сотрудника.

export type Scope = { mode: "mine" | "all" | "employee"; ownerId: string | null };

/** Менеджеру всегда «Мои»; руководителю — «Все» (по умолчанию), «Мои» или конкретный сотрудник. */
export function resolveScope(user: SessionUser, requested: { scope?: string | null; employee?: string | null }): Scope {
  if (user.role !== "admin") return { mode: "mine", ownerId: user.id };
  if (requested.employee && z.uuid().safeParse(requested.employee).success) return { mode: "employee", ownerId: requested.employee };
  if (requested.scope === "mine") return { mode: "mine", ownerId: user.id };
  return { mode: "all", ownerId: null };
}

const num = z.coerce.number();

async function rpc<T>(fn: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  const db = await createUserClient();
  const { data, error } = await db.rpc(fn, args);
  if (error) throw mapDbError(error);
  return schema.parse(data);
}

// ── Рабочий стол ──

const desktopSchema = z.object({
  tasks: z.object({ overdue: num, overdue_in_period: num, open: num, created_in_period: num, done_in_period: num }),
  deals: z.object({
    open: num,
    open_sum: num,
    unassigned: num,
    new: num,
    new_sum: num,
    won: num,
    won_sum: num,
    lost: num,
    without_tasks: num,
    without_tasks_sum: num,
  }),
  sources: z.array(z.object({ source: z.string(), channel: z.string().nullable(), count: num, sum: num })),
  managers: z.array(z.object({ id: z.uuid().nullable(), name: z.string().nullable(), open: num, open_sum: num, new: num })),
  payments: z.object({ net: num, count: num, prepayments: num }),
  measurements: z.object({ pending: num, scheduled: num, overdue: num, done_in_period: num }),
  calls: z.object({ incoming: num, missed: num, outgoing: num, outgoing_answered: num, talk_seconds: num }),
  chats: z.object({ awaiting: num, incoming: num, sent: num }),
});
export type DesktopReport = z.infer<typeof desktopSchema>;

export async function desktopReport(user: SessionUser, period: Period, scope: Scope): Promise<DesktopReport> {
  assertStaff(user);
  return rpc("rpt_desktop", { p_from: period.from, p_to: period.to, p_owner: scope.ownerId }, desktopSchema);
}

// ── Анализ продаж ──

const funnelSchema = z.object({
  cohort: num,
  stages: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      color: z.string(),
      kind: z.enum(["open", "won", "lost"]),
      code: z.string().nullable(),
      now: num,
      now_sum: num,
      entered: num,
      entered_sum: num,
      lost: num,
      lost_sum: num,
      reached: num.nullable(),
      avg_days: num.nullable(),
    }),
  ),
});
export type FunnelReport = z.infer<typeof funnelSchema>;

export async function funnelReport(user: SessionUser, period: Period, scope: Scope): Promise<FunnelReport> {
  assertStaff(user);
  return rpc("rpt_funnel", { p_from: period.from, p_to: period.to, p_owner: scope.ownerId }, funnelSchema);
}

// ── Сводный отчёт ──

const seriesSchema = z.array(z.object({ bucket: z.string(), new: num, won: num, won_sum: num, lost: num, payments: num }));
export type SeriesPoint = z.infer<typeof seriesSchema>[number];

export async function seriesReport(user: SessionUser, period: Period, scope: Scope, bucket: Bucket): Promise<SeriesPoint[]> {
  assertStaff(user);
  return rpc("rpt_series", { p_from: period.from, p_to: period.to, p_owner: scope.ownerId, p_bucket: bucket }, seriesSchema);
}

// ── Отчёт по сотрудникам ──

const employeesSchema = z.array(
  z.object({
    id: z.uuid(),
    name: z.string(),
    role: z.enum(["admin", "manager", "measurer"]),
    active: z.boolean(),
    open_deals: num,
    open_sum: num,
    new_deals: num,
    won: num,
    won_sum: num,
    lost: num,
    notes: num,
    tasks_open: num,
    tasks_overdue: num,
    tasks_done: num,
    calls_in: num,
    calls_out: num,
    talk_seconds: num,
    messages: num,
    payments: num,
  }),
);
export type EmployeeRow = z.infer<typeof employeesSchema>[number];

export async function employeesReport(user: SessionUser, period: Period, scope: Scope): Promise<EmployeeRow[]> {
  assertStaff(user);
  return rpc("rpt_employees", { p_from: period.from, p_to: period.to, p_owner: scope.ownerId }, employeesSchema);
}

// ── Сделки по менеджерам за период (сводный отчёт) ──

const managersSchema = z.array(
  z.object({ id: z.uuid().nullable(), name: z.string().nullable(), new: num, won: num, won_sum: num, lost: num, open: num }),
);
export type ManagerPeriodRow = z.infer<typeof managersSchema>[number];

/** Новые, успешные и отказы за период по текущему ответственному (id null — без ответственного). */
export async function managersReport(user: SessionUser, period: Period, scope: Scope): Promise<ManagerPeriodRow[]> {
  assertStaff(user);
  return rpc("rpt_managers", { p_from: period.from, p_to: period.to, p_owner: scope.ownerId }, managersSchema);
}

// ── Звонки ──

const callsSchema = z.array(
  z.object({
    id: z.uuid().nullable(),
    name: z.string().nullable(),
    ext: z.string().nullable(),
    in: num,
    out: num,
    out_answered: num,
    missed: num,
    talk_in: num,
    talk_out: num,
  }),
);
export type CallsRow = z.infer<typeof callsSchema>[number];

export async function callsReport(user: SessionUser, period: Period, scope: Scope): Promise<CallsRow[]> {
  assertStaff(user);
  return rpc("rpt_calls", { p_from: period.from, p_to: period.to, p_owner: scope.ownerId }, callsSchema);
}

export type CallFilter = "all" | "in" | "out" | "missed";

/**
 * Журнал звонков за период: последние сначала, по 50. В «Мои» — звонки сотрудника, а пропущенные (у них нет
 * сотрудника) — по его сделкам.
 */
export async function callsLog(
  user: SessionUser,
  period: Period,
  scope: Scope,
  filter: CallFilter,
  before: string | null,
): Promise<{ items: CallDTO[]; hasMore: boolean }> {
  assertStaff(user);
  const db = await createUserClient();
  const byDealOwner = Boolean(scope.ownerId) && filter === "missed";
  const select = byDealOwner ? CALL_SELECT.replace("deal:deals(", "deal:deals!inner(") : CALL_SELECT;
  let q = db.from("calls").select(select).eq("status", "ended").gte("started_at", period.from).lt("started_at", period.to);
  if (scope.ownerId) q = byDealOwner ? q.eq("deal.owner_id", scope.ownerId) : q.eq("employee_id", scope.ownerId);
  if (filter === "in") q = q.eq("direction", "in").eq("result", "answered");
  if (filter === "out") q = q.eq("direction", "out");
  if (filter === "missed") q = q.eq("direction", "in").eq("result", "missed");
  if (before) q = q.lt("started_at", before);
  const { data, error } = await q.order("started_at", { ascending: false }).limit(51);
  if (error) throw mapDbError(error);
  const rows = parseCalls(data);
  return { items: rows.slice(0, 50), hasMore: rows.length > 50 };
}

/** Сотрудники для выбора в фильтре (только руководителю). */
export async function staffForFilter(user: SessionUser): Promise<{ id: string; name: string }[]> {
  if (user.role !== "admin") return [];
  const db = await createUserClient();
  const { data, error } = await db.from("profiles").select("id, full_name, role, active").in("role", ["admin", "manager"]).order("full_name");
  if (error) throw mapDbError(error);
  return z
    .array(z.object({ id: z.uuid(), full_name: z.string(), role: z.string(), active: z.boolean() }))
    .parse(data ?? [])
    .filter((p) => p.active)
    .map((p) => ({ id: p.id, name: p.full_name }));
}

// ── Продажи по внесённой оплате ──

const salesSchema = z.object({
  totals: z.object({ sales: num, sales_sum: num, no_amount: num, paid_by_sales: num, received: num, incoming: num, refunds: num }),
  managers: z.array(z.object({ id: z.uuid().nullable(), name: z.string().nullable(), sales: num, sales_sum: num, received: num })),
  list: z.array(
    z.object({
      number: num,
      client: z.string().nullable(),
      owner: z.string().nullable(),
      paid_on: z.string(),
      amount: num.nullable(),
      paid: num,
      stage: z.string().nullable(),
      stage_color: z.string().nullable(),
    }),
  ),
});
export type SalesReport = z.infer<typeof salesSchema>;

/**
 * Настоящие продажи за период: сделка — продажа с первой внесённой оплаты (не по переносу в «Успешно»);
 * отменённые оплаты не считаются, сделка с полным возвратом — не продажа. «Поступило» — деньги периода минус возвраты.
 */
export async function salesReport(user: SessionUser, period: Period, scope: Scope): Promise<SalesReport> {
  assertStaff(user);
  return rpc("rpt_sales", { p_from: period.from, p_to: period.to, p_owner: scope.ownerId }, salesSchema);
}
