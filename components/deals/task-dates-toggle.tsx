"use client";

import { useState, useTransition } from "react";
import { setTaskDatesAction } from "@/app/theme-actions";

/**
 * Галочка «Даты задач»: задачи не на сегодня показываются датой, а не пустым кружком.
 * Переключает атрибут data-dates на обёртке страницы сразу, а настройку запоминает в cookie этого браузера.
 */
export function TaskDatesToggle({ initial, rootId }: { initial: boolean; rootId: string }) {
  const [on, setOn] = useState(initial);
  const [, startTransition] = useTransition();
  return (
    <label
      className="inline-flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-pill px-3 py-1.5 text-sm text-muted hover:text-ink"
      title="Показывать сроки задач не на сегодня датой вместо пустого кружка"
    >
      <input
        type="checkbox"
        className="size-4 accent-accent"
        checked={on}
        onChange={(e) => {
          const next = e.target.checked;
          setOn(next);
          const root = document.getElementById(rootId);
          if (root) root.dataset.dates = next ? "on" : "off";
          startTransition(() => setTaskDatesAction(next));
        }}
      />
      Даты задач
    </label>
  );
}
