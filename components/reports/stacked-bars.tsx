import { cn } from "@/lib/cn";

export type StackRow = { key: string; label: string; sublabel?: string; a: number; b: number; display: string; muted?: boolean };

/**
 * Горизонтальные полосы из двух частей (например, входящие и исходящие): цвета 1 и 2 палитры графиков, между частями —
 * зазор 2px, значения подписаны текстом (цвет не единственный носитель смысла). Легенда — сверху.
 */
export function StackedBars({ rows, labels, title }: { rows: StackRow[]; labels: [string, string]; title: string }) {
  const max = Math.max(0, ...rows.map((r) => r.a + r.b));
  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-4 text-sm text-muted" aria-hidden="true">
        <span className="inline-flex items-center gap-2">
          <span className="size-2.5 rounded-[3px] bg-chart-1" />
          {labels[0]}
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="size-2.5 rounded-[3px] bg-chart-2" />
          {labels[1]}
        </span>
      </div>
      <ul aria-label={title} className="space-y-4">
        {rows.map((r) => {
          const total = r.a + r.b;
          const width = max > 0 ? (total / max) * 100 : 0;
          return (
            <li key={r.key} title={`${r.label}: ${labels[0].toLowerCase()} ${r.a}, ${labels[1].toLowerCase()} ${r.b}`}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0">
                  <span className={cn("block truncate font-medium", r.muted && "text-muted")}>{r.label}</span>
                  {r.sublabel ? <span className="block truncate text-xs text-subtle">{r.sublabel}</span> : null}
                </span>
                <span className="shrink-0 text-right tabular-nums">
                  <span className="font-semibold">{r.display}</span>
                </span>
              </div>
              <div className="mt-1.5 flex h-2.5 gap-[2px]" style={{ width: `${width}%`, minWidth: total > 0 ? 6 : 0 }} aria-hidden="true">
                {r.a > 0 ? <span className={cn("h-full bg-chart-1", r.b > 0 ? "" : "rounded-r-[4px]")} style={{ flexGrow: r.a }} /> : null}
                {r.b > 0 ? <span className="h-full rounded-r-[4px] bg-chart-2" style={{ flexGrow: r.b }} /> : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
