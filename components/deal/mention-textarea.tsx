"use client";

import { useRef, useState } from "react";
import { Textarea } from "@/components/ui/field";
import { cn } from "@/lib/cn";

type Person = { id: string; name: string };

/** Текст примечания с подсказкой «@»: выбранный коллега вставляется как «@Полное Имя» — ему придёт уведомление. */
export function MentionTextarea({
  id,
  value,
  onChange,
  people,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  people: Person[];
  placeholder?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);

  const q = (query ?? "").toLocaleLowerCase("ru");
  const matches = query === null ? [] : people.filter((p) => p.name.toLocaleLowerCase("ru").split(/\s+/).some((w) => w.startsWith(q)) || p.name.toLocaleLowerCase("ru").startsWith(q)).slice(0, 6);

  function detect(text: string, caret: number) {
    const m = text.slice(0, caret).match(/(?:^|\s)@([^\s@]{0,30})$/u);
    setQuery(m ? (m[1] ?? "") : null);
    setActive(0);
  }

  function pick(p: Person) {
    const el = ref.current;
    if (!el) return;
    const caret = el.selectionStart ?? value.length;
    const before = value.slice(0, caret).replace(/@([^\s@]{0,30})$/u, `@${p.name} `);
    const next = before + value.slice(caret);
    onChange(next);
    setQuery(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(before.length, before.length);
    });
  }

  return (
    <div className="relative">
      <Textarea
        ref={ref}
        id={id}
        value={value}
        rows={2}
        maxLength={10000}
        placeholder={placeholder}
        aria-autocomplete="list"
        aria-expanded={matches.length > 0}
        aria-controls={`${id}-mentions`}
        onChange={(e) => {
          onChange(e.target.value);
          detect(e.target.value, e.target.selectionStart ?? e.target.value.length);
        }}
        onKeyDown={(e) => {
          if (!matches.length) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => (a + 1) % matches.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => (a - 1 + matches.length) % matches.length);
          } else if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            const p = matches[active];
            if (p) pick(p);
          } else if (e.key === "Escape") {
            setQuery(null);
          }
        }}
        onBlur={() => setTimeout(() => setQuery(null), 150)}
      />
      {matches.length ? (
        <ul id={`${id}-mentions`} role="listbox" className="absolute left-0 right-0 top-full z-20 mt-1 overflow-hidden rounded-sm border border-rule bg-raised shadow-lg">
          {matches.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(p);
                }}
                className={cn("block w-full px-3 py-2 text-left text-sm", i === active ? "bg-accent-soft text-accent" : "hover:bg-sunken")}
              >
                @{p.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
