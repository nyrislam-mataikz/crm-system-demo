"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";

/**
 * Фото на весь экран просмотра: по умолчанию вписано целиком и растянуто до размера окна (даже небольшое фото
 * не остаётся крошечным посередине). Нажатие — увеличить вдвое (детали бланка, номер на чеке), повторное — обратно;
 * увеличенное двигается прокруткой (на телефоне — пальцем). На телефоне работает и обычный жест «щипок».
 */
export function ZoomImage({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [zoom, setZoom] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const click = useRef<{ x: number; y: number } | null>(null);

  // после увеличения — прокрутить к месту нажатия
  useEffect(() => {
    const el = box.current;
    const at = click.current;
    if (!zoom || !el || !at) return;
    el.scrollLeft = at.x * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = at.y * el.scrollHeight - el.clientHeight / 2;
  }, [zoom]);

  return (
    <div ref={box} className={cn("size-full overflow-auto overscroll-contain", zoom ? "cursor-zoom-out" : "flex cursor-zoom-in items-center justify-center", className)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- файл по временной ссылке хранилища, оптимизатор Next не нужен */}
      <img
        src={src}
        alt={alt}
        draggable={false}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          click.current = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
          setZoom((z) => !z);
        }}
        className={cn("select-none rounded-sm shadow-2xl", zoom ? "h-[200%] w-auto max-w-none" : "size-full object-contain")}
        title={zoom ? "Нажмите, чтобы уменьшить" : "Нажмите, чтобы увеличить"}
      />
    </div>
  );
}

/** Фото из переписки поверх страницы (раньше открывалось в новой вкладке маленьким). Esc или ✕ — закрыть. */
export function ImageLightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.documentElement.style.overflow = prev;
    };
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label={alt} className="fixed inset-0 z-50 flex flex-col bg-black/90 text-white backdrop-blur-sm">
      <header className="flex items-center justify-end gap-2 px-3 py-2" style={{ paddingTop: "max(0.5rem, env(safe-area-inset-top))" }}>
        <a href={`${src}?download=1`} className="rounded-pill bg-white/10 px-3 py-1.5 text-sm font-semibold hover:bg-white/20">
          Скачать
        </a>
        <button ref={closeRef} type="button" onClick={onClose} className="inline-flex size-10 items-center justify-center rounded-pill text-xl hover:bg-white/10" aria-label="Закрыть">
          ✕
        </button>
      </header>
      <div className="min-h-0 flex-1 p-2 sm:p-4">
        <ZoomImage src={src} alt={alt} />
      </div>
    </div>
  );
}
