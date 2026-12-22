"use client";

import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { plural } from "@/lib/domain/dates";
import { doorsSchema, type Door } from "@/lib/domain/measurement-form";

// Черновик дверей в браузере — на случай, если на объекте пропала связь или закрылась вкладка.
// Только двери (размеры и настройки): имя, телефон и адрес клиента в браузере не храним.
const draftKey = (id: string) => `demo:measurement-draft:${id}`;
type Draft = { doors: Door[]; savedAt: number };

function readDraft(id: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(id));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Draft>;
    const doors = doorsSchema.safeParse(v.doors);
    return doors.success && Array.isArray(v.doors) && typeof v.savedAt === "number" ? { doors: v.doors, savedAt: v.savedAt } : null;
  } catch {
    return null;
  }
}

export function writeDraft(id: string, doors: Door[]) {
  try {
    localStorage.setItem(draftKey(id), JSON.stringify({ doors, savedAt: Date.now() } satisfies Draft));
  } catch {
    /* хранилище недоступно — работаем без черновика */
  }
}

export function dropDraft(id: string) {
  try {
    localStorage.removeItem(draftKey(id));
  } catch {
    /* нет хранилища — нечего удалять */
  }
}

export const timeOf = (ms: number) => new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Almaty" });

const noop = () => () => {};

/** Предложение восстановить черновик, найденный при открытии бланка. Хранилище есть только в браузере — на сервере ничего не рисуем. */
export function DraftBanner(props: { id: string; serverDoors: Door[]; onRestore: (doors: Door[]) => void; onDismiss: () => void }) {
  const isClient = useSyncExternalStore(noop, () => true, () => false);
  return isClient ? <DraftPrompt {...props} /> : null;
}

function DraftPrompt({ id, serverDoors, onRestore, onDismiss }: { id: string; serverDoors: Door[]; onRestore: (doors: Door[]) => void; onDismiss: () => void }) {
  // черновик — каким он был при открытии страницы (дальнейшие правки его перезаписывают)
  const [draft] = useState(() => readDraft(id));
  if (!draft || JSON.stringify(draft.doors) === JSON.stringify(serverDoors)) return null;
  const n = draft.doors.length;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm">
      <span>
        Есть несохранённый черновик от {timeOf(draft.savedAt)}: {n} {plural(n, "дверь", "двери", "дверей")}.
      </span>
      <span className="flex gap-2">
        <Button size="sm" onClick={() => onRestore(draft.doors)}>
          Восстановить
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            dropDraft(id);
            onDismiss();
          }}
        >
          Удалить
        </Button>
      </span>
    </div>
  );
}
