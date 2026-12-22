"use client";

import { useEffect, useRef, useState } from "react";
import { Spinner } from "@/components/ui/spinner";

/**
 * PDF прямо в CRM — через PDF.js (просмотрщик Firefox): страницы рисуются в странице, на телефоне тоже (мобильный Chrome
 * сам PDF в странице не показывает). Байты берутся у CRM (/api/deals/files/<id>?view=pdf) — после проверки прав.
 * Библиотека грузится только при открытии PDF.
 */
export function PdfViewer({ src, title }: { src: string; title: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; pages: number }>({ status: "loading", pages: 0 });

  useEffect(() => {
    const host = box.current;
    let cancelled = false;
    let destroy: (() => void) | undefined;
    void (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        if (!pdfjs.GlobalWorkerOptions.workerPort) {
          pdfjs.GlobalWorkerOptions.workerPort = new Worker(new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
        }
        const res = await fetch(src, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const task = pdfjs.getDocument({ data: new Uint8Array(await res.arrayBuffer()) });
        destroy = () => void task.destroy();
        const doc = await task.promise;
        if (cancelled || !host) return;
        setState({ status: "ready", pages: doc.numPages });
        const width = host.clientWidth;
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        // страницы по очереди: первая появляется сразу, остальные дорисовываются ниже
        for (let n = 1; n <= Math.min(doc.numPages, 60); n++) {
          if (cancelled) return;
          const page = await doc.getPage(n);
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: (width / base.width) * ratio });
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          canvas.style.width = "100%";
          canvas.className = "mb-3 rounded-sm bg-white shadow-md";
          canvas.setAttribute("aria-label", `${title}, страница ${n}`);
          host.appendChild(canvas);
          await page.render({ canvas, canvasContext: canvas.getContext("2d")!, viewport }).promise;
        }
      } catch {
        if (!cancelled) setState({ status: "error", pages: 0 });
      }
    })();
    return () => {
      cancelled = true;
      destroy?.();
      host?.replaceChildren();
    };
  }, [src, title]);

  return (
    <div className="mx-auto w-full max-w-5xl">
      {state.status === "loading" ? (
        <div className="flex items-center justify-center gap-2 py-16 text-sm text-white/80">
          <Spinner className="size-5" /> Открываю PDF…
        </div>
      ) : null}
      {state.status === "error" ? <p className="py-16 text-center text-sm text-white/80">Не удалось показать PDF — скачайте файл.</p> : null}
      <div ref={box} />
      {state.status === "ready" && state.pages > 60 ? <p className="pb-6 text-center text-sm text-white/80">Показаны первые 60 страниц из {state.pages} — остальное в скачанном файле.</p> : null}
    </div>
  );
}
