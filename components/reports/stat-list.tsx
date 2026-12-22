import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

const TONE = { default: "text-ink", danger: "text-danger", warning: "text-warning", success: "text-success" } as const;

/** Карточка с несколькими показателями строками: подпись слева, число справа. */
export function StatList({ title, rows, footer }: { title: string; rows: { label: string; value: ReactNode; tone?: keyof typeof TONE; hint?: string }[]; footer?: ReactNode }) {
  return (
    <div className="rounded-lg border border-rule bg-raised p-5">
      <div className="mb-3 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">{title}</div>
      <dl className="divide-y divide-rule">
        {rows.map((r) => (
          <div key={r.label} className="flex items-baseline justify-between gap-3 py-2 first:pt-0 last:pb-0" title={r.hint}>
            <dt className="text-sm text-muted">{r.label}</dt>
            <dd className={cn("font-display text-lg font-semibold tabular-nums", TONE[r.tone ?? "default"])}>{r.value}</dd>
          </div>
        ))}
      </dl>
      {footer ? <div className="mt-3 text-sm">{footer}</div> : null}
    </div>
  );
}
