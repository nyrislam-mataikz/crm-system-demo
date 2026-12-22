"use client";

import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import { clampWindowPos, parseWindowPos, type WindowPos } from "@/lib/calls/window-position";

// Окно звонка можно перетащить за шапку, чтобы оно не закрывало карточку сделки. Место запоминается в браузере
// сотрудника (общее для звонилки и карточки звонка), двойной щелчок по шапке возвращает окно в угол.
// Окно никогда не уходит за край окна браузера: ни при перетаскивании, ни когда окно браузера сделали меньше, ни когда
// сохранённое место осталось от большого монитора — шапка всегда видна, и окно можно вернуть.
// На телефоне окно во всю ширину и не двигается.

const KEY = "demo.call-window";
const WIDE = "(min-width: 640px)";

function read(): WindowPos | null {
  try {
    return parseWindowPos(JSON.parse(window.localStorage.getItem(KEY) ?? "null"));
  } catch {
    return null;
  }
}

function write(pos: WindowPos | null) {
  try {
    if (pos) window.localStorage.setItem(KEY, JSON.stringify(pos));
    else window.localStorage.removeItem(KEY);
  } catch {
    // приватный режим: просто не запоминаем
  }
}

// одно место на звонилку и карточку звонка: передвинули одно окно — второе появится там же
let shared: WindowPos | null | undefined;
const listeners = new Set<() => void>();
function current(): WindowPos | null {
  if (shared === undefined) shared = read();
  return shared;
}
function setShared(next: WindowPos | null) {
  if (next === shared || (next && shared && next.right === shared.right && next.bottom === shared.bottom)) return;
  shared = next;
  listeners.forEach((l) => l());
}
function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

// широкий экран (окно можно двигать) — на телефоне сохранённое место не применяется
function subscribeWide(cb: () => void) {
  const mq = window.matchMedia(WIDE);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
const isWide = () => window.matchMedia(WIDE).matches;

function viewport() {
  return { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
}

/** Место с учётом настоящего размера окна и экрана. */
function clampFor(p: WindowPos, el: HTMLElement): WindowPos {
  return clampWindowPos(p, { width: el.offsetWidth, height: el.offsetHeight }, viewport());
}

export function useDraggable<T extends HTMLElement>() {
  // окно появляется и пропадает (звонилку свернули, карточка звонка исчезла) — следим за самим элементом, а не только
  // за местом: раньше проверка подключалась, когда окна ещё не было, и сохранённое место за краем экрана не исправлялось
  const node = useRef<T | null>(null);
  const [el, setEl] = useState<T | null>(null);
  const ref = useCallback((n: T | null) => {
    node.current = n;
    setEl(n);
  }, []);
  // на сервере и при гидратации — место по классам; окна звонка всё равно появляются позже
  const saved = useSyncExternalStore(subscribe, current, () => null);
  const wide = useSyncExternalStore(subscribeWide, isWide, () => false);
  const pos = wide ? saved : null;
  const placed = pos !== null;
  const [dragging, setDragging] = useState(false);

  // до первой отрисовки и дальше: окно выросло (клавиши, вторая карточка), экран стал меньше, место осталось от другого
  // монитора — возвращаем в видимую часть и запоминаем исправленное место
  useLayoutEffect(() => {
    if (!placed || !el) return;
    const fit = () => {
      const p = current();
      if (!p || el.offsetWidth === 0) return;
      const next = clampFor(p, el);
      if (next.right !== p.right || next.bottom !== p.bottom) {
        setShared(next);
        write(next);
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    window.addEventListener("resize", fit);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [placed, el]);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    const win = node.current;
    if (!win || e.button !== 0 || !isWide()) return;
    if ((e.target as HTMLElement).closest("button, a, input")) return;
    e.preventDefault();
    const r = win.getBoundingClientRect();
    const vp = viewport();
    const start = { x: e.clientX, y: e.clientY, right: vp.width - r.right, bottom: vp.height - r.bottom };
    let last: WindowPos | null = null;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    setDragging(true);
    const move = (ev: PointerEvent) => {
      last = clampFor({ right: start.right - (ev.clientX - start.x), bottom: start.bottom - (ev.clientY - start.y) }, win);
      setShared(last);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      handle.removeEventListener("lostpointercapture", up);
      setDragging(false);
      if (last) write(clampFor(last, win));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
    handle.addEventListener("lostpointercapture", up);
  }, []);

  const reset = useCallback(() => {
    setShared(null);
    write(null);
  }, []);

  return {
    ref,
    /** inline-стиль окна: пока его не двигали — место по классам (правый нижний угол) */
    style: pos ? { right: pos.right, bottom: pos.bottom } : undefined,
    dragging,
    handleProps: {
      onPointerDown,
      onDoubleClick: reset,
      title: "Перетащите, чтобы передвинуть окно. Двойной щелчок — вернуть в угол",
    },
  };
}
