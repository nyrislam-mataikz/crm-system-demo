"use client";

import { useState } from "react";
import { formatDuration } from "@/lib/calls/format";

/** Запись разговора в списке: кнопка «▶ 1:23» открывает проигрыватель только по нажатию (50 строк не грузят 50 файлов). */
export function RecordingPlayer({ callId, seconds }: { callId: string; seconds: number | null }) {
  const [open, setOpen] = useState(false);
  const src = `/api/calls/${callId}/recording`;
  if (open) {
    return (
      <span className="inline-flex items-center gap-2">
        <audio controls autoPlay preload="none" src={src} className="h-8 w-56 max-w-full" />
        <a href={`${src}?download=1`} className="text-xs font-semibold text-accent hover:underline">
          Скачать
        </a>
      </span>
    );
  }
  return (
    <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 rounded-pill px-2.5 py-1 text-sm font-semibold text-accent hover:bg-accent-soft" aria-label="Слушать запись разговора">
      <svg viewBox="0 0 24 24" className="size-3.5" fill="currentColor" aria-hidden="true">
        <path d="M8 5v14l11-7z" />
      </svg>
      {formatDuration(seconds)}
    </button>
  );
}
