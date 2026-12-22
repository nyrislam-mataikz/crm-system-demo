import { cn } from "@/lib/cn";

/** Логотип; product — подпись раздела («CRM» или «ERP»). */
export function Logo({ className, compact = false, product = "CRM" }: { className?: string; compact?: boolean; product?: "CRM" | "ERP" }) {
  return (
    <span className={cn("inline-flex items-baseline gap-1.5 font-display font-bold tracking-display text-ink", className)}>
      <span className="text-lg uppercase">Demo</span>
      {compact ? null : <span className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">{product}</span>}
    </span>
  );
}
