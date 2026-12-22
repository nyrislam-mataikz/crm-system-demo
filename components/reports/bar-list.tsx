import Link from "next/link";
import { StageDot } from "@/components/deals/bits";
import { cn } from "@/lib/cn";
import type { ColorKey } from "@/lib/domain/stages";

/** href — подпись становится ссылкой (например, расшифровка по менеджеру в ERP) */
export type BarItem = { key: string; label: string; value: number; display: string; secondary?: string; dot?: ColorKey; href?: string };

/**
 * Список с горизонтальными полосами: один цвет (сравнение величин, а не категорий), тонкая полоса со скруглённым
 * концом от общей базы, значение — текстом справа. Цвет этапа — только точкой у подписи.
 */
export function BarList({ items, label, className }: { items: BarItem[]; label: string; className?: string }) {
  const max = Math.max(0, ...items.map((i) => i.value));
  return (
    <ul aria-label={label} className={cn("space-y-3.5", className)}>
      {items.map((i) => (
        <li key={i.key} title={`${i.label}: ${i.display}${i.secondary ? ` · ${i.secondary}` : ""}`}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="flex min-w-0 items-center gap-2">
              {i.dot ? <StageDot colorKey={i.dot} /> : null}
              {i.href ? (
                <Link href={i.href} className="truncate font-medium text-accent hover:underline">
                  {i.label}
                </Link>
              ) : (
                <span className="truncate">{i.label}</span>
              )}
            </span>
            <span className="shrink-0 font-semibold tabular-nums">{i.display}</span>
          </div>
          <div
            className="mt-1.5 h-2 rounded-r-[4px] bg-accent"
            style={{ width: `${max > 0 ? (i.value / max) * 100 : 0}%`, minWidth: i.value > 0 ? 4 : 0 }}
            aria-hidden="true"
          />
          {i.secondary ? <div className="mt-1 text-xs text-subtle">{i.secondary}</div> : null}
        </li>
      ))}
    </ul>
  );
}
