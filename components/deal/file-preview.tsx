"use client";

import { useEffect, useRef } from "react";
import { formatDayMonth, toBizParts } from "@/lib/domain/dates";
import { formatFileSize, type DealFileDTO } from "@/lib/domain/deal-files";
import { ZoomImage } from "@/components/ui/zoom-image";
import { PdfViewer } from "./pdf-viewer";

/** Что умеет показать окно предпросмотра. HEIC, Word, Excel браузер не показывает — их только скачать. */
export type PreviewKind = "image" | "pdf" | "video" | "audio" | "none";

export function previewKind(mime: string): PreviewKind {
  if (/^image\/(jpeg|png|gif|webp)$/.test(mime)) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime === "video/mp4" || mime === "video/quicktime") return "video";
  if (/^audio\/(ogg|mpeg|mp4|aac)$/.test(mime)) return "audio";
  return "none";
}

const fileUrl = (id: string, download = false) => `/api/deals/files/${id}${download ? "?download=1" : ""}`;

/**
 * Предпросмотр файла сделки поверх страницы — без перехода в другую вкладку: фото, PDF (все страницы), видео, звук.
 * Стрелки ← → (и кнопки) листают файлы сделки, Esc закрывает.
 */
export function FilePreview({ files, index, onIndex, onClose, title }: { files: DealFileDTO[]; index: number; onIndex: (i: number) => void; onClose: () => void; title: (f: DealFileDTO) => string }) {
  const f = files[index];
  const closeRef = useRef<HTMLButtonElement>(null);
  const count = files.length;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight" && count > 1) onIndex((index + 1) % count);
      if (e.key === "ArrowLeft" && count > 1) onIndex((index - 1 + count) % count);
    };
    document.addEventListener("keydown", onKey);
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.documentElement.style.overflow = prev;
    };
  }, [index, count, onIndex, onClose]);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  if (!f) return null;
  const kind = previewKind(f.mime);
  const { date, time } = toBizParts(new Date(f.createdAt));
  const nav = "absolute top-1/2 z-10 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-pill bg-black/45 text-2xl text-white hover:bg-black/70";

  return (
    <div role="dialog" aria-modal="true" aria-label={`Просмотр: ${title(f)}`} className="fixed inset-0 z-50 flex flex-col bg-black/90 backdrop-blur-sm text-white">
      <header className="flex items-center gap-3 border-b border-white/10 px-4 py-2.5" style={{ paddingTop: "max(0.625rem, env(safe-area-inset-top))" }}>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{title(f)}</div>
          <div className="truncate text-xs text-white/60">
            {f.filename ? `${f.filename} · ` : ""}
            {formatFileSize(f.size)} · {formatDayMonth(date)}, {time}
            {count > 1 ? ` · ${index + 1} из ${count}` : ""}
          </div>
        </div>
        <a href={fileUrl(f.id, true)} className="shrink-0 rounded-pill bg-white/10 px-3 py-1.5 text-sm font-semibold hover:bg-white/20">
          Скачать
        </a>
        <button ref={closeRef} type="button" onClick={onClose} className="inline-flex size-10 shrink-0 items-center justify-center rounded-pill text-xl hover:bg-white/10" aria-label="Закрыть">
          ✕
        </button>
      </header>

      <div className="relative min-h-0 flex-1 overflow-auto" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {count > 1 ? (
          <>
            <button type="button" className={`${nav} left-3`} onClick={() => onIndex((index - 1 + count) % count)} aria-label="Предыдущий файл">
              ‹
            </button>
            <button type="button" className={`${nav} right-3`} onClick={() => onIndex((index + 1) % count)} aria-label="Следующий файл">
              ›
            </button>
          </>
        ) : null}

        {kind === "image" ? (
          // на весь экран, нажатие — увеличить вдвое (раньше небольшое фото оставалось крошечным посередине)
          <div className="h-full p-2 sm:p-4">
            <ZoomImage key={f.id} src={fileUrl(f.id)} alt={title(f)} />
          </div>
        ) : kind === "pdf" ? (
          <div className="px-2 py-4 sm:px-6">
            <PdfViewer key={f.id} src={`/api/deals/files/${f.id}?view=pdf`} title={title(f)} />
          </div>
        ) : kind === "video" ? (
          <div className="flex h-full items-center justify-center p-4">
            <video key={f.id} src={fileUrl(f.id)} controls autoPlay className="max-h-full max-w-full rounded-sm" />
          </div>
        ) : kind === "audio" ? (
          <div className="flex h-full items-center justify-center p-4">
            <audio key={f.id} src={fileUrl(f.id)} controls autoPlay className="w-full max-w-md" />
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="text-sm text-white/80">Этот файл браузер показать не может{f.mime === "image/heic" ? " (фото HEIC с iPhone)" : ""}.</div>
            <a href={fileUrl(f.id, true)} className="rounded-pill bg-white px-4 py-2 text-sm font-semibold text-black hover:bg-white/90">
              Скачать файл
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
