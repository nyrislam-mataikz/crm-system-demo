"use client";

import { cn } from "@/lib/cn";

/**
 * Выбор одного варианта из нескольких (радиогруппа).
 * pill — «пилюля» для коротких вариантов («Установка: Есть / Нет»);
 * chips — отдельные «чипы» для длинных: на узком экране переносятся целиком, а не ломают рамку.
 */
export function Segmented<T extends string | number | boolean | null>({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
  variant = "pill",
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  className?: string;
  variant?: "pill" | "chips";
}) {
  const chips = variant === "chips";
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(chips ? "flex flex-wrap gap-2" : "inline-flex max-w-full flex-wrap gap-0.5 rounded-pill border border-rule p-0.5", className)}
    >
      {options.map((o) => {
        const checked = value === o.value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={checked}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              "min-h-9 rounded-pill px-3.5 py-1.5 text-sm transition-colors disabled:opacity-60",
              chips ? "border font-medium" : "font-semibold",
              checked ? "border-inverse bg-inverse text-ink-inverse" : cn("text-muted hover:text-ink", chips && "border-rule"),
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Отметка-«чип» для независимых флажков (фурнитура, покрытие). */
export function Chip({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "inline-flex min-h-9 items-center gap-1.5 rounded-pill border px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-60",
        checked ? "border-accent bg-accent-soft text-accent" : "border-rule text-muted hover:text-ink",
      )}
    >
      <span aria-hidden="true" className={cn("inline-flex size-4 items-center justify-center rounded-[4px] border text-[11px]", checked ? "border-accent bg-accent text-accent-fg" : "border-rule-strong")}>
        {checked ? "✓" : ""}
      </span>
      {children}
    </button>
  );
}
