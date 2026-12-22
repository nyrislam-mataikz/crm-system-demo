import type { Role } from "@/lib/domain/policy";
import type { NavItem } from "./nav";

// Меню ERP. Видимость — удобство, не защита: каждая страница проверяет роль и команду сама.
// Руководитель: финансы, KPI, зарплата, расходы, цех. Менеджер продаж: свой план. Цех: станки и план цеха.

export const ERP_NAV: (NavItem & { team?: "sales" | "workshop" })[] = [
  { href: "/", label: "Финансы", icon: "chart", roles: ["admin"], mobile: true },
  { href: "/kpi", label: "KPI и планы", icon: "target", roles: ["admin"], mobile: true },
  { href: "/payroll", label: "Зарплата", icon: "wallet", roles: ["admin"], mobile: true },
  { href: "/expenses", label: "Расходы", icon: "receipt", roles: ["admin"] },
  { href: "/workshop", label: "Цех", icon: "factory", roles: ["admin"] },
  { href: "/my-plan", label: "Мой план", icon: "target", roles: ["manager"], mobile: true, team: "sales" },
  { href: "/workshop", label: "Цех", icon: "factory", roles: ["manager"], mobile: true, team: "workshop" },
];

export function erpNavFor(role: Role, team: "sales" | "workshop"): NavItem[] {
  return ERP_NAV.filter((i) => i.roles.includes(role) && (!i.team || i.team === team));
}

/** Главная ERP по роли: руководителю — финансы, менеджеру — свой план, цеху — цех. */
export function erpHomeFor(role: Role, team: "sales" | "workshop"): string {
  if (role === "admin") return "/";
  return team === "workshop" ? "/workshop" : "/my-plan";
}
