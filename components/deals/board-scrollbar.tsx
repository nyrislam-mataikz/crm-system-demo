"use client";

import { useEffect, useRef, type RefObject } from "react";

/**
 * Полоса прокрутки над доской сделок. У обычной мышки нет прокрутки вбок, а родная полоса — внизу, под длинными
 * колонками (а на Mac ещё и прячется). Своя полоса всегда видна: ползунок можно тянуть, по дорожке — щёлкнуть,
 * колесо мыши над полосой листает доску вбок, кнопки ‹ › — на колонку.
 */
export function BoardScrollbar({ boardRef, watch }: { boardRef: RefObject<HTMLDivElement | null>; watch: unknown }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const board = boardRef.current;
    const wrap = wrapRef.current;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!board || !wrap || !track || !thumb) return;

    const metrics = () => {
      const max = board.scrollWidth - board.clientWidth;
      const tw = track.clientWidth;
      const w = Math.min(tw, Math.max(48, (tw * board.clientWidth) / Math.max(board.scrollWidth, 1)));
      return { max, tw, w };
    };
    const draw = () => {
      const { max, tw, w } = metrics();
      wrap.hidden = max <= 1;
      thumb.style.width = `${w}px`;
      thumb.style.transform = `translateX(${max > 0 ? (board.scrollLeft / max) * (tw - w) : 0}px)`;
    };

    let drag: { x: number; left: number } | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const { max, tw, w } = metrics();
      if (e.target !== thumb && tw > w) {
        // щелчок по дорожке: ползунок встаёт под курсор
        const x = e.clientX - track.getBoundingClientRect().left - w / 2;
        board.scrollLeft = (Math.min(Math.max(x, 0), tw - w) / (tw - w)) * max;
      }
      drag = { x: e.clientX, left: board.scrollLeft };
      track.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      const { max, tw, w } = metrics();
      if (tw > w) board.scrollLeft = drag.left + ((e.clientX - drag.x) / (tw - w)) * max;
    };
    const onUp = () => {
      drag = null;
    };
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      board.scrollLeft += e.deltaY;
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(board);
    ro.observe(track);
    for (const col of Array.from(board.children)) ro.observe(col);
    board.addEventListener("scroll", draw, { passive: true });
    track.addEventListener("pointerdown", onDown);
    track.addEventListener("pointermove", onMove);
    track.addEventListener("pointerup", onUp);
    track.addEventListener("pointercancel", onUp);
    wrap.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      ro.disconnect();
      board.removeEventListener("scroll", draw);
      track.removeEventListener("pointerdown", onDown);
      track.removeEventListener("pointermove", onMove);
      track.removeEventListener("pointerup", onUp);
      track.removeEventListener("pointercancel", onUp);
      wrap.removeEventListener("wheel", onWheel);
    };
  }, [boardRef, watch]);

  const by = (dir: 1 | -1) => boardRef.current?.scrollBy({ left: dir * 300, behavior: "smooth" });
  const arrow = "flex size-8 shrink-0 items-center justify-center rounded-pill border border-rule bg-raised text-lg leading-none text-muted hover:text-ink";

  return (
    <div ref={wrapRef} className="sticky top-0 z-10 -mx-4 mb-1 hidden items-center gap-2 bg-canvas px-4 py-1.5 sm:-mx-6 sm:px-6 lg:-mx-8 lg:flex lg:px-8">
      <button type="button" onClick={() => by(-1)} className={arrow} aria-label="Листать доску влево">
        ‹
      </button>
      <div ref={trackRef} data-board-track className="relative h-3 min-w-0 flex-1 cursor-pointer touch-none rounded-pill bg-sunken" aria-hidden="true">
        <div ref={thumbRef} className="absolute inset-y-0 left-0 cursor-grab rounded-pill bg-rule-strong/60 hover:bg-rule-strong active:cursor-grabbing" />
      </div>
      <button type="button" onClick={() => by(1)} className={arrow} aria-label="Листать доску вправо">
        ›
      </button>
    </div>
  );
}
