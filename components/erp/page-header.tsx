import type { ReactNode } from "react";

/** Шапка страницы ERP: подпись раздела, заголовок, справа — фильтры и кнопки. */
export function ErpHeader({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">ERP · {eyebrow}</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display sm:text-3xl">{title}</h1>
      </div>
      {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
    </div>
  );
}
