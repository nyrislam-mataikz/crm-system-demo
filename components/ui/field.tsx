import type { ComponentProps, ReactNode, SelectHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

// Ширина по умолчанию — на всю строку, если в className не задана своя (w-…).
// Без tailwind-merge два класса ширины конфликтовали бы непредсказуемо.
const hasWidth = (className?: string) => /(^|\s)(w-|max-w-|min-w-)/.test(className ?? "");

const fieldBase = cn(
  "rounded-sm border border-rule bg-raised px-3.5 py-2.5 text-ink placeholder:text-subtle",
  "transition-colors focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25",
  "disabled:cursor-not-allowed disabled:opacity-60 aria-[invalid=true]:border-danger",
);

/** Класс поля ввода на всю ширину (для нестандартных элементов). */
export const inputClass = cn("w-full", fieldBase);

/** Подпись поля в стиле сайта: капс, разрядка, приглушённый цвет. */
export function Eyebrow({ children, className, htmlFor }: { children: ReactNode; className?: string; htmlFor?: string }) {
  const cls = cn("mb-1.5 block text-[11px] font-semibold uppercase tracking-eyebrow text-subtle", className);
  return htmlFor ? (
    <label htmlFor={htmlFor} className={cls}>
      {children}
    </label>
  ) : (
    <span className={cls}>{children}</span>
  );
}

export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mb-4", className)}>
      <Eyebrow htmlFor={htmlFor}>{label}</Eyebrow>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} className="mt-1.5 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={`${htmlFor}-hint`} className="mt-1.5 text-sm text-subtle">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function Input({ className, ...rest }: ComponentProps<"input">) {
  return <input className={cn(fieldBase, !hasWidth(className) && "w-full", className)} {...rest} />;
}

export function Textarea({ className, ...rest }: ComponentProps<"textarea">) {
  return <textarea className={cn(fieldBase, "min-h-24", !hasWidth(className) && "w-full", className)} {...rest} />;
}

/**
 * Выпадающий список со своей стрелкой (нативная стрелка macOS обрезала текст в низких полях).
 * inline — по ширине содержимого; bare — без рамки, для «пилюль» в шапке карточки.
 */
export function Select({
  className,
  children,
  inline = false,
  bare = false,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { inline?: boolean; bare?: boolean }) {
  return (
    <span className={cn("relative", inline ? "inline-flex" : "flex w-full")}>
      <select
        className={cn(
          "w-full appearance-none pr-9",
          bare
            ? "cursor-pointer rounded-pill bg-transparent py-1.5 pl-1 text-sm font-semibold text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 disabled:cursor-not-allowed disabled:opacity-60"
            : fieldBase,
          className,
        )}
        {...rest}
      >
        {children}
      </select>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-subtle"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </span>
  );
}
