"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * Модальное окно на нативном <dialog>: фокус-ловушка, Esc и aria-modal — силами браузера.
 * На телефоне — нижняя шторка во всю ширину.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  className,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  className?: string;
  /** широкое окно (просмотр документа) вместо обычного узкого */
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // своё имя у каждого окна: на странице их может быть много (по одному на строку)
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onCancel={onClose}
      aria-labelledby={titleId}
      className={cn(
        "m-0 mt-auto w-full max-w-none rounded-t-lg border border-rule bg-raised p-0 text-ink backdrop:bg-black/50",
        wide ? "sm:m-auto sm:max-w-6xl sm:rounded-lg" : "sm:m-auto sm:max-w-md sm:rounded-lg",
        className,
      )}
    >
      <div className="flex items-center justify-between border-b border-rule px-5 py-4">
        <h2 id={titleId} className="font-display text-lg font-semibold tracking-display">
          {title}
        </h2>
        <button type="button" onClick={onClose} className="inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken" aria-label="Закрыть">
          ✕
        </button>
      </div>
      <div className={cn("overflow-y-auto px-5 py-5", wide ? "max-h-[85dvh]" : "max-h-[75dvh]")}>{children}</div>
    </dialog>
  );
}
