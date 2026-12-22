import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/cn";

export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-lg border border-rule bg-raised", className)} {...rest} />;
}

export function CardHeader({ title, eyebrow, actions }: { title: ReactNode; eyebrow?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule px-5 py-4">
      <div className="min-w-0">
        {eyebrow ? (
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">{eyebrow}</div>
        ) : null}
        <h2 className="font-display text-lg font-semibold tracking-display">{title}</h2>
      </div>
      {/* на узком экране действия переносятся под заголовок, а не выталкивают страницу вбок */}
      {actions ? <div className="flex max-w-full shrink-0 items-center gap-2 overflow-x-auto">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <p className="font-display text-base font-semibold">{title}</p>
      {text ? <p className="max-w-sm text-sm text-muted">{text}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
