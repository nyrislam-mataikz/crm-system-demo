import "server-only";
import { resolvePeriod, type Period } from "@/lib/domain/periods";
import type { SessionUser } from "./auth";
import { resolveScope, staffForFilter, type Scope } from "./dal/reports";
import { notFound } from "next/navigation";
import { seesMoney } from "@/lib/domain/policy";

// Параметры отчёта из адреса страницы: период и чьи цифры. Чужой сотрудник в адресе у менеджера игнорируется.

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export type ReportContext = {
  period: Period;
  scope: Scope;
  scopeLabel: string;
  staff: { id: string; name: string }[];
  param: (key: string) => string | null;
  /** Те же период и сотрудник — для ссылок на другие отчёты. */
  qs: string;
};

export async function reportContext(user: SessionUser, searchParams: SearchParams): Promise<ReportContext> {
  // отчёты — продажи и деньги: цеху не показываем (все страницы аналитики и «Рабочий стол» идут через эту функцию)
  if (!seesMoney(user)) notFound();
  const sp = await searchParams;
  const param = (k: string) => {
    const v = sp[k];
    return typeof v === "string" && v.length <= 100 ? v : null;
  };
  const period = resolvePeriod({ p: param("p"), from: param("from"), to: param("to") });
  const staff = await staffForFilter(user);
  let scope = resolveScope(user, { scope: param("scope"), employee: param("employee") });
  if (scope.mode === "employee" && !staff.some((s) => s.id === scope.ownerId)) scope = { mode: "all", ownerId: null };
  const scopeLabel = scope.mode === "all" ? "Все сотрудники" : scope.mode === "mine" ? "Мои" : (staff.find((s) => s.id === scope.ownerId)?.name ?? "Сотрудник");
  const keep = new URLSearchParams();
  for (const k of ["p", "from", "to", "scope", "employee"]) {
    const v = param(k);
    if (v) keep.set(k, v);
  }
  return { period, scope, scopeLabel, staff, param, qs: keep.toString() };
}
