import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

const TONE = { default: "text-ink", accent: "text-accent", success: "text-success", danger: "text-danger", warning: "text-warning" } as const;

/** Плитка показателя: подпись, крупное число, под ним — пояснения (как плитки рабочего стола amoCRM, в стиле DEMO). */
export function StatTile({
  title,
  value,
  tone = "default",
  sub,
  className,
  href,
}: {
  title: string;
  value: ReactNode;
  tone?: keyof typeof TONE;
  sub?: ReactNode;
  className?: string;
  href?: string;
}) {
  const body = (
    <>
      <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">{title}</div>
      <div className={cn("mt-2 font-display text-[32px] font-semibold leading-none tracking-display tabular-nums", TONE[tone])}>{value}</div>
      {sub ? <div className="mt-3 space-y-0.5 text-sm text-muted">{sub}</div> : null}
    </>
  );
  const cls = cn("block rounded-lg border border-rule bg-raised p-5", href && "transition-colors hover:border-rule-strong", className);
  return href ? (
    <a href={href} className={cls}>
      {body}
    </a>
  ) : (
    <div className={cls}>{body}</div>
  );
}
