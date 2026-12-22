"use client";

import { useRef, useState } from "react";

// Перетаскивание карточек мышью и пальцем на Pointer Events (логика из шаблона crm, без HTML5 DnD).
// Мышь: тянем за любое место карточки после сдвига >5px.
// Палец: только за ручку [data-drag-handle] (у неё touch-action: none) — свайп по карточке листает колонки.
// Цель — колонка (data-stage-id) под курсором; порядок внутри колонки задаёт время перехода в этап.

type DragState = {
  id: string | null;
  el: HTMLElement | null;
  startX: number;
  startY: number;
  active: boolean;
  touch: boolean;
  hold: ReturnType<typeof setTimeout> | null;
  moved: boolean;
  moveH: ((e: PointerEvent) => void) | null;
  upH: ((e: PointerEvent) => void) | null;
  cancelH: (() => void) | null;
};

const EMPTY: DragState = { id: null, el: null, startX: 0, startY: 0, active: false, touch: false, hold: null, moved: false, moveH: null, upH: null, cancelH: null };

export function useBoardDrag(onDrop: (dealId: string, stageId: string) => void) {
  const drag = useRef<DragState>({ ...EMPTY });
  const [overStage, setOverStage] = useState<string | null>(null);

  function detach() {
    const d = drag.current;
    if (d.moveH) window.removeEventListener("pointermove", d.moveH);
    if (d.upH) window.removeEventListener("pointerup", d.upH);
    if (d.cancelH) window.removeEventListener("pointercancel", d.cancelH);
    d.moveH = d.upH = d.cancelH = null;
  }

  function stageAt(x: number, y: number): string | null {
    const col = document.elementFromPoint(x, y)?.closest("[data-stage-id]") as HTMLElement | null;
    return col?.dataset.stageId ?? null;
  }

  function activate() {
    const d = drag.current;
    if (!d.el || d.active) return;
    d.active = true;
    d.el.style.zIndex = "50";
    d.el.style.opacity = "0.92";
    d.el.style.pointerEvents = "none"; // чтобы elementFromPoint видел колонку под карточкой
    d.el.style.cursor = "grabbing";
    if (d.touch && typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate(25);
  }

  function end(commit: boolean, x = 0, y = 0) {
    const d = drag.current;
    if (d.hold) clearTimeout(d.hold);
    detach();
    const target = d.active && commit && d.id ? stageAt(x, y) : null;
    if (d.el) {
      d.el.style.transform = "";
      d.el.style.zIndex = "";
      d.el.style.opacity = "";
      d.el.style.pointerEvents = "";
      d.el.style.cursor = "";
    }
    const id = d.id;
    const wasActive = d.active;
    drag.current = { ...EMPTY, moved: wasActive };
    setOverStage(null);
    if (target && id) onDrop(id, target);
    // после переноса следующий чистый клик снова открывает карточку
    if (wasActive) setTimeout(() => (drag.current.moved = false), 50);
  }

  function onMove(e: PointerEvent) {
    const d = drag.current;
    if (!d.id) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.active) {
      if (d.touch) {
        if (Math.hypot(dx, dy) > 12) end(false); // это прокрутка, а не перенос
      } else if (Math.hypot(dx, dy) > 5) {
        d.moved = true;
        activate();
      }
      return;
    }
    if (e.cancelable) e.preventDefault();
    if (d.el) d.el.style.transform = `translate(${dx}px, ${dy}px) rotate(1.5deg)`;
    setOverStage(stageAt(e.clientX, e.clientY));
  }

  function onPointerDown(e: React.PointerEvent<HTMLElement>, dealId: string) {
    if (e.button !== 0) return;
    const touch = e.pointerType === "touch" || e.pointerType === "pen";
    if (touch && !(e.target as HTMLElement).closest("[data-drag-handle]")) return; // это прокрутка/тап
    detach();
    const moveH = (ev: PointerEvent) => onMove(ev);
    const upH = (ev: PointerEvent) => end(true, ev.clientX, ev.clientY);
    const cancelH = () => end(false);
    drag.current = {
      ...EMPTY,
      id: dealId,
      el: e.currentTarget,
      startX: e.clientX,
      startY: e.clientY,
      touch,
      moveH,
      upH,
      cancelH,
    };
    window.addEventListener("pointermove", moveH, { passive: false });
    window.addEventListener("pointerup", upH);
    window.addEventListener("pointercancel", cancelH);
    if (touch) activate(); // за ручку — сразу
  }

  /** true, если только что тащили — клик по карточке не должен открывать её. */
  function justDragged() {
    return drag.current.moved;
  }

  return { overStage, onPointerDown, justDragged };
}
