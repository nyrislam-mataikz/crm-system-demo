"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/cn";

const ITEMS = [
  { href: "/analytics/revenue", label: "Продажи" },
  { href: "/analytics/sales", label: "Анализ продаж" },
  { href: "/analytics/summary", label: "Сводный отчёт" },
  { href: "/analytics/employees", label: "Отчёт по сотрудникам" },
  { href: "/analytics/calls", label: "Звонки" },
];

/** Разделы аналитики: слева на компьютере, вкладками сверху на телефоне. Период и сотрудник сохраняются при переходе. */
export function AnalyticsNav() {
  const pathname = usePathname();
  const params = useSearchParams();
  const keep = new URLSearchParams();
  for (const k of ["p", "from", "to", "scope", "employee"]) {
    const v = params.get(k);
    if (v) keep.set(k, v);
  }
  const qs = keep.toString();
  return (
    <nav aria-label="Разделы аналитики" className="mb-5 lg:mb-0">
      <div className="mb-3 hidden text-[11px] font-semibold uppercase tracking-eyebrow text-subtle lg:block">Аналитика</div>
      <ul className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0">
        {ITEMS.map((i) => {
          const active = pathname === i.href;
          return (
            <li key={i.href} className="shrink-0">
              <Link
                href={qs ? `${i.href}?${qs}` : i.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "block rounded-pill px-3.5 py-2 text-sm font-medium transition-colors",
                  active ? "bg-accent-soft text-accent" : "text-muted hover:bg-sunken hover:text-ink",
                )}
              >
                {i.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
