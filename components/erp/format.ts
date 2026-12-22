import { metricIsMoney, type PlanMetric } from "@/lib/domain/erp";
import { count, money } from "@/lib/reports/format";

/** Значение показателя плана: деньги — «1 250 000 ₸», штуки — «12» (дробная цель ступени, например 14,4 двери, — вверх: 15). */
export function metricValue(metric: PlanMetric, value: number): string {
  // «|| 0»: Math.ceil(0 - 1e-9) = -0, и без этого ноль показывался как «-0»
  return metricIsMoney(metric) ? money(value) : count(Math.ceil(value - 1e-9) || 0);
}

/** Процент одной строкой: «87 %», «120 %». Вниз: 99,9 % — ещё не 100 %, ступень не взята. */
export function percentLabel(p: number): string {
  return `${Math.floor(p + 1e-9)} %`;
}

/** Дата «16.11.2026» из ISO. */
export function dateRu(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}.${m}.${y}`;
}
