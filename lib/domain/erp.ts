import { bizToday, plural, type IsoDate } from "./dates";
import { COATING_LABEL, COATINGS } from "./measurement-form";

// ERP: планы (KPI), ступени бонуса, оклад и процент, авансы, расходы, цех. Чистые функции и подписи — без базы.
// Сами расчёты делает Postgres (rpt_erp_*): здесь — то, что нужно экрану (подписи, прогресс, какой месяц показать).

// ── Показатели плана ──
export const PLAN_METRICS = ["deals_won", "doors_sold", "revenue_won", "payments", "doors_produced", "leads_received", "leads_prepaid"] as const;
export type PlanMetric = (typeof PLAN_METRICS)[number];
/** Показатели плана сотрудника (план цеха — только doors_produced). */
export const EMPLOYEE_METRICS: readonly PlanMetric[] = ["deals_won", "doors_sold", "revenue_won", "payments", "leads_received", "leads_prepaid"];
/** Показатели плана лидов: их можно поставить общим планом на всех менеджеров (делится поровну). */
export const LEAD_METRICS: readonly PlanMetric[] = ["leads_received", "leads_prepaid"];

export const METRIC_LABEL: Record<PlanMetric, string> = {
  deals_won: "Успешные сделки, шт",
  doors_sold: "Проданные двери, шт",
  revenue_won: "Сумма успешных сделок, ₸",
  payments: "Поступления, ₸",
  doors_produced: "Изготовлено дверей, шт",
  leads_received: "Полученные лиды, шт",
  leads_prepaid: "Лиды с предоплатой, шт",
};

export const METRIC_HINT: Record<PlanMetric, string> = {
  deals_won: "Сделки, закрытые как «Успешно» в этом месяце (по ответственному)",
  doors_sold: "Двери по успешным сделкам месяца: по бланку замера, иначе по пожеланиям клиента, иначе «кол-во дверей» в сделке",
  revenue_won: "Сумма сделок, закрытых как «Успешно» в этом месяце",
  payments: "Все поступления за месяц по сделкам сотрудника (предоплаты и доплаты минус возвраты)",
  doors_produced: "Двери сделок, попавших на этап «изготовлено» в этом месяце (этап задаётся в разделе «Цех»)",
  leads_received:
    "Новые заявки, доставшиеся менеджеру за месяц: по кругу, из ночной очереди, взятый звонок. Повторные клиенты не считаются. Опоздал на смену — получил меньше заявок",
  leads_prepaid: "Сделки менеджера, по которым первая предоплата пришла в этом месяце",
};

/** Деньги или штуки — для формата значений. */
export function metricIsMoney(metric: PlanMetric): boolean {
  return metric === "revenue_won" || metric === "payments";
}

/** Показатели, у которых можно ограничить вид дверей (покрытие). План цеха — по всем дверям. */
export function metricAllowsDoorKind(metric: PlanMetric): boolean {
  return metric === "doors_sold" || metric === "revenue_won";
}

// ── Виды дверей = покрытия из бланка замера ──
export const DOOR_KINDS = COATINGS;
export type DoorKind = (typeof DOOR_KINDS)[number];
export const DOOR_KIND_LABEL: Record<DoorKind, string> = COATING_LABEL;

export function planTitle(metric: PlanMetric, doorKind: DoorKind | null, title: string | null): string {
  if (title) return title;
  const base = METRIC_LABEL[metric];
  return doorKind ? `${base.replace(/, [^,]+$/, "")} · ${DOOR_KIND_LABEL[doorKind]}` : base;
}

// ── Ступени бонуса ──
export type RewardKind = "fixed" | "percent";
export type Tier = { threshold_percent: number; reward_kind: RewardKind; reward_value: number };

export const REWARD_LABEL: Record<RewardKind, string> = { fixed: "фиксированная сумма", percent: "% от суммы успешных сделок месяца" };

/**
 * Какая ступень достигнута при выполнении плана на percent %. Бонус — за самую высокую достигнутую ступень
 * (ступени не суммируются). percent-награда считается от суммы успешных сделок сотрудника за месяц (revenue).
 * Та же логика — в базе (rpt_erp_tier_bonus): расчёт зарплаты делает она.
 */
export function reachedTier(tiers: readonly Tier[], percent: number): Tier | null {
  let best: Tier | null = null;
  for (const t of tiers) {
    if (t.threshold_percent <= percent && (best === null || t.threshold_percent > best.threshold_percent)) best = t;
  }
  return best;
}

export function tierBonus(tier: Tier | null, revenue: number): number {
  if (!tier) return 0;
  if (tier.reward_kind === "fixed") return tier.reward_value;
  return Math.round(Math.max(revenue, 0) * tier.reward_value) / 100;
}

/** Следующая недостигнутая ступень — к чему стремиться. */
export function nextTier(tiers: readonly Tier[], percent: number): Tier | null {
  const ahead = tiers.filter((t) => t.threshold_percent > percent).sort((a, b) => a.threshold_percent - b.threshold_percent);
  return ahead[0] ?? null;
}

// ── Авансы ──
/** Удержание аванса: только из оклада; что не поместилось — остаётся долгом на следующий месяц. */
export function advanceDeduction(outstanding: number, baseSalary: number): { deducted: number; carry: number } {
  const deducted = Math.max(0, Math.min(outstanding, baseSalary));
  return { deducted, carry: outstanding - deducted };
}

// ── Месяцы ──
export type MonthKey = string; // «2026-11»

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isMonthKey(v: string): v is MonthKey {
  return MONTH_RE.test(v);
}

/** Месяц из параметра адреса (?m=2026-11); непонятное — текущий месяц по Алматы. Не дальше чем на 12 месяцев вперёд. */
export function resolveMonth(param: string | null | undefined, now: Date = new Date()): MonthKey {
  const current = bizToday(now).slice(0, 7);
  if (!param || !isMonthKey(param)) return current;
  return param > shiftMonth(current, 12) ? current : param;
}

export function shiftMonth(month: MonthKey, delta: number): MonthKey {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7)) - 1 + delta;
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Первый день месяца — как ждёт база (period_month). */
export function monthStart(month: MonthKey): IsoDate {
  return `${month}-01`;
}

export function monthEnd(month: MonthKey): IsoDate {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, "0")}`;
}

/**
 * Период расшифровки цифр за месяц (параметры адреса для resolvePeriod): текущий месяц — «Месяц» (с 1-го по сегодня,
 * как считают план и зарплата), прошедший — весь месяц, будущий — null (цифр ещё нет).
 */
export function monthPeriodQuery(month: MonthKey, now: Date = new Date()): string | null {
  const current = bizToday(now).slice(0, 7);
  if (!isMonthKey(month) || month > current) return null;
  if (month === current) return "p=month";
  return `p=custom&from=${monthStart(month)}&to=${monthEnd(month)}`;
}

/** Адрес расшифровки на ERP: сотрудник (null — вся компания), период (как monthPeriodQuery или ?p=…), раздел (#cash). */
export function breakdownHref(employeeId: string | null, periodQuery: string, section?: "won" | "cash" | "leads" | "prepaid"): string {
  const q = [employeeId ? `emp=${encodeURIComponent(employeeId)}` : null, periodQuery || null].filter(Boolean).join("&");
  return `/breakdown${q ? `?${q}` : ""}${section ? `#${section}` : ""}`;
}

const MONTHS_RU = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];

export function monthLabel(month: MonthKey): string {
  return `${MONTHS_RU[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

/** Сколько дней месяца прошло (для «темпа»): сегодня включительно; прошедший месяц — все дни, будущий — 0. */
export function monthProgress(month: MonthKey, now: Date = new Date()): { passed: number; total: number } {
  const today = bizToday(now);
  const total = Number(monthEnd(month).slice(8, 10));
  if (today.slice(0, 7) > month) return { passed: total, total };
  if (today.slice(0, 7) < month) return { passed: 0, total };
  return { passed: Number(today.slice(8, 10)), total };
}

export function doorsWord(n: number): string {
  return `${n} ${plural(n, "дверь", "двери", "дверей")}`;
}

// ── Цех: ресурс деталей ──
export type PartState = "ok" | "soon" | "due";

/** Состояние детали по остатку ресурса: меньше 20 % — «скоро», 0 и меньше — «пора менять». */
export function partState(used: number, total: number): { state: PartState; remaining: number; percent: number } {
  const remaining = total - used;
  const percent = total > 0 ? Math.min(100, Math.max(0, Math.round((used / total) * 100))) : 100;
  const state: PartState = remaining <= 0 ? "due" : remaining / total <= 0.2 ? "soon" : "ok";
  return { state, remaining, percent };
}

export const PART_STATE_LABEL: Record<PartState, string> = { ok: "В норме", soon: "Скоро обслуживание", due: "Пора обслужить" };

// ── Расходы ──
export const EXPENSE_PLACE_LABEL = { office: "Офис", workshop: "Цех" } as const;
export const EXPENSE_KIND_LABEL = { rent: "Аренда", utilities: "Коммунальные услуги", other: "Прочее" } as const;

export const COMMISSION_BASIS_LABEL = { payments: "от поступлений за месяц", revenue_won: "от суммы успешных сделок месяца" } as const;
export type CommissionBasis = keyof typeof COMMISSION_BASIS_LABEL;
