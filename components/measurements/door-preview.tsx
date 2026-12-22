"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { FLOOR_GAP, FRAME_DEPTH, FRAME_FACE, sceneDims, type Hinge } from "@/lib/domain/door-scene";
import { OPENING_LABEL, extensionLabel, hingesLabel, type Door } from "@/lib/domain/measurement-form";

/**
 * 3D-эскиз двери в бланке замерщика — как чертёж в AutoCAD или Revit: белые плоскости с тонкими контурами, стена
 * со штриховкой, пол — сетка, размерные линии. Текстур нет. То, что замерщик добавил к двери, выделено своим цветом:
 * фрамуга — синим, наличник — оранжевым, добор — зелёным (легенда под эскизом). На чистом CSS (preserve-3d), без
 * 3D-библиотек — не тормозит и на слабом телефоне. Эскиз — вид из коридора; размеры подписаны прямо на модели,
 * нажатие на подпись открывает нужное поле.
 *
 * В карточке эскиз маленький и страница под ним должна прокручиваться, поэтому палец там браузер отдаёт прокрутке.
 * Нажатие на эскиз раскрывает его на весь экран: там один палец поворачивает (в том числе вид сверху), два — приближают
 * и сдвигают, есть кнопки «+», «−», «Сверху» и «Сбросить».
 */

export type SceneField = "width" | "height" | "ceiling" | "wall" | "transom" | "extension" | "casing" | "opening";

/** rx — высота взгляда (плюс — сверху, минус — снизу), ry — поворот вокруг двери */
type View = { rx: number; ry: number };
type Cam = { view: View; zoom: number; pan: { x: number; y: number } };

const VIEW0: View = { rx: 7, ry: -26 };
/** «сверху»: круто, но стена ещё читается, а на полу видна дуга хода створки */
const VIEW_TOP: View = { rx: 52, ry: -20 };
const CAM0: Cam = { view: VIEW0, zoom: 1, pan: { x: 0, y: 0 } };
const RX_MIN = -12;
const RX_MAX = 58;
const ZOOM_MIN = 0.6;
const ZOOM_MAX = 4;
/** полоса пола под линией пола, px */
const FLOOR_PX = 30;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** где на полотне стоят петли (доли высоты сверху): от верха до низа поровну, крайние — на 10–12 % от края */
function hingePos(n: number): number[] {
  if (n <= 1) return [0.12];
  const a = n <= 3 ? 0.12 : 0.1;
  return Array.from({ length: n }, (_, i) => a + ((1 - 2 * a) * i) / (n - 1));
}

/** Цвета выделенных элементов — как слои на чертеже. */
export const ELEMENT_COLOR = {
  transom: { stroke: "#0284c7", fill: "rgba(2,132,199,.14)" },
  casing: { stroke: "#d97706", fill: "rgba(217,119,6,.16)" },
  extension: { stroke: "#059669", fill: "rgba(5,150,105,.22)" },
} as const;

/** штриховка стены (как разрез в Revit), сетка пола, контур */
const HATCH = "repeating-linear-gradient(45deg, rgba(100,116,139,.28) 0 1px, transparent 1px 9px)";
const LINE = "border-ink/55";

function edgeColor(door: Door): string | null {
  if (door.edge === "aluminum")
    return door.edge_color === "gold" ? "#c8a24a" : door.edge_color === "champagne" ? "#cdb98f" : door.edge_color === "gray" ? "#9ca0a6" : "#1e1f22";
  if (door.edge === "veneer") return "#9a6b3f";
  if (door.edge === "enamel") return "#dcd9d2";
  return null;
}

/* ── жесты: поворот одним пальцем, приближение и сдвиг двумя, колесо мыши ── */

type Pt = { x: number; y: number };
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function useOrbit(initial: Cam, opts: { zoom: boolean; onTap?: () => void }) {
  const [cam, setCam] = useState(initial);
  // обработчики жестов читают актуальную камеру через ref (сами они создаются раз в кадр, а жест длится много кадров)
  const camRef = useRef(cam);
  useEffect(() => {
    camRef.current = cam;
  }, [cam]);
  const pointers = useRef(new Map<number, Pt>());
  // с чего начался жест: камера, расстояние и середина между пальцами, сдвинулся ли палец (иначе это нажатие),
  // и не началось ли касание на подписи-кнопке: сцена захватывает указатель, поэтому обычный click до кнопки не доходит
  const start = useRef<{ cam: Cam; dist: number; mid: Pt; p: Pt; moved: boolean; btn: HTMLElement | null } | null>(null);
  const { zoom: zoomable, onTap } = opts;

  const two = () => {
    const [a, b] = [...pointers.current.values()];
    return a && b ? { d: dist(a, b), m: mid(a, b) } : null;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, p);
    const t = two();
    const btn = (e.target as HTMLElement).closest?.("button") ?? null;
    start.current = t
      ? { cam: camRef.current, dist: t.d, mid: t.m, p, moved: true, btn: null }
      : { cam: camRef.current, dist: 0, mid: p, p, moved: start.current?.moved ?? false, btn };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    const p = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, p);
    const st = start.current;
    if (!st) return;
    const t = two();
    if (t && zoomable) {
      st.moved = true;
      const zoom = clamp((st.cam.zoom * t.d) / Math.max(st.dist, 1), ZOOM_MIN, ZOOM_MAX);
      setCam({ ...st.cam, zoom, pan: { x: st.cam.pan.x + (t.m.x - st.mid.x), y: st.cam.pan.y + (t.m.y - st.mid.y) } });
    } else if (pointers.current.size === 1) {
      const dx = p.x - st.p.x;
      const dy = p.y - st.p.y;
      if (Math.hypot(dx, dy) > 4) st.moved = true;
      setCam((c) => ({ ...c, view: { ry: clamp(st.cam.view.ry + dx * 0.4, -75, 75), rx: clamp(st.cam.view.rx + dy * 0.3, RX_MIN, RX_MAX) } }));
    }
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    pointers.current.delete(e.pointerId);
    const st = start.current;
    if (pointers.current.size === 0) {
      start.current = null;
      if (st && !st.moved && e.type !== "pointercancel") {
        if (st.btn) st.btn.click();
        else onTap?.();
      }
      return;
    }
    // один палец убрали после приближения — дальше поворот оставшимся от текущего положения
    const [rest] = [...pointers.current.values()];
    if (rest) start.current = { cam: camRef.current, dist: 0, mid: rest, p: rest, moved: true, btn: null };
  };

  // функции стабильны между кадрами: на них завязаны эффекты (колесо мыши) — иначе эффект перезапускался бы каждый кадр
  const initialRef = useRef(initial);
  const zoomBy = useCallback((k: number) => setCam((c) => ({ ...c, zoom: clamp(c.zoom * k, ZOOM_MIN, ZOOM_MAX) })), []);
  const setView = useCallback((view: View) => setCam((c) => ({ ...c, view })), []);
  const reset = useCallback(() => setCam(initialRef.current), []);

  return { cam, zoomBy, setView, reset, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp } };
}

/* ── сама сцена: рисует дверь в прямоугольнике w×h по камере cam ── */

function DoorScene({
  door,
  w,
  h,
  cam,
  onTag,
  sidePx = 0,
  labelScale = 1,
}: {
  door: Door;
  w: number;
  h: number;
  cam: Cam;
  onTag?: (f: SceneField) => void;
  /** место по бокам (px), зарезервированное под подписи, — на весь экран телефона, где сцену ограничивает ширина */
  sidePx?: number;
  /** подписи не растут вместе с приближением: 1 / zoom */
  labelScale?: number;
}) {
  const [swung, setSwung] = useState(false);
  // полотно приоткрывается после первого кадра — видно, в какую сторону оно ходит
  useEffect(() => {
    const t = requestAnimationFrame(() => setSwung(true));
    return () => cancelAnimationFrame(t);
  }, []);

  const dims = sceneDims(door);
  const { view } = cam;
  const sideMm = sidePx ? 150 : 650;
  const s = Math.max(0.001, Math.min((w - 2 * sidePx) / (dims.width + 2 * dims.casingW + 2 * sideMm), (h - FLOOR_PX - 6) / dims.ceiling));
  const px = (mm: number) => mm * s;
  const cx = w / 2;
  // модель по центру по вертикали (на телефоне во весь экран сцену ограничивает ширина, и сверху остаётся воздух)
  const floorY = Math.min(h - FLOOR_PX, Math.round((h + px(dims.ceiling)) / 2));
  const { width: W, height: H, transomH: T, transomW: TW, casingW: C, casingTop: CT, depth: D } = dims;
  const top = H + T;
  const halfBox = cx / s;
  const leafZ = -FRAME_DEPTH * 0.45;
  // прямоугольник на плоскости стены: x — вправо от середины проёма, y — вверх от пола (мм)
  const rect = (x1: number, y1: number, x2: number, y2: number): CSSProperties => ({ left: cx + px(x1), top: floorY - px(y2), width: px(x2 - x1), height: px(y2 - y1) });
  const z = (mm: number) => `translateZ(${px(mm)}px)`;
  const edge = edgeColor(door);
  // в узкой сцене добор по сторонам не влезает в подпись целиком — показываем разброс, подробности в полях
  const extSides = [door.extension_left_mm, door.extension_top_mm, door.extension_right_mm].filter((v): v is number => v !== null);
  const narrow = w < 560;
  const extText = !narrow || new Set(extSides).size <= 1 ? extensionLabel(door) : `${Math.min(...extSides)}–${Math.max(...extSides)}`;
  const hasExt = extSides.length > 0;
  // стена — белая плоскость со штриховкой и контуром; коробка — серая
  const wall = cn("absolute border bg-raised", LINE);
  const frame = cn("absolute border bg-[#cfd6de] dark:bg-[#3b434d]", LINE);

  // откос проёма от фасада вглубь: коробка (80 мм) → добор этой стороны (выделен) → стена
  const reveal = (extMm: number, orient: "left" | "right" | "top") =>
    [
      { key: "frame", from: 0, to: FRAME_DEPTH, cls: "bg-[#cfd6de] dark:bg-[#3b434d]", style: {} as CSSProperties },
      {
        key: "ext",
        from: FRAME_DEPTH,
        to: FRAME_DEPTH + extMm,
        cls: "",
        style: { background: ELEMENT_COLOR.extension.fill, outline: `1px solid ${ELEMENT_COLOR.extension.stroke}`, outlineOffset: -1 } as CSSProperties,
      },
      { key: "wall", from: FRAME_DEPTH + extMm, to: D, cls: "bg-raised", style: { backgroundImage: HATCH } as CSSProperties },
    ]
      .filter((p) => p.to > p.from)
      .map((p) => {
        // добор по бокам — на свою высоту (по умолчанию до верха коробки)
        const extTop = p.key === "ext" && orient !== "top" ? Math.max(0, top - dims.extH) : 0;
        const pos: CSSProperties =
          orient === "left"
            ? { left: px(p.from), width: px(p.to - p.from), top: px(extTop), bottom: 0 }
            : orient === "right"
              ? { right: px(p.from), width: px(p.to - p.from), top: px(extTop), bottom: 0 }
              : { top: px(p.from), height: px(p.to - p.from), left: 0, right: 0 };
        return <span key={p.key} className={cn("absolute border-ink/40", p.cls, p.key !== "ext" && "border-r")} style={{ ...pos, ...p.style }} />;
      });

  // подпись размера: всегда повёрнута к зрителю, по нажатию — к полю ввода. Боковые подписи прижаты к краю
  // от двери (align), чтобы не ложиться на полотно: на телефоне дверь на эскизе уже самой подписи.
  const tag = (
    field: SceneField,
    x: number,
    y: number,
    text: ReactNode,
    tone: "ok" | "ask" | "warn" = "ok",
    align: "center" | "left" | "right" = "center",
    color?: string,
  ) => (
    <button
      key={`${field}:${x}:${y}`}
      type="button"
      tabIndex={-1}
      onClick={() => onTag?.(field)}
      className="absolute"
      style={{
        left: cx + px(x),
        top: floorY - px(y),
        transform: `translate(${align === "center" ? "-50%" : align === "left" ? "0" : "-100%"},-50%) ${z(800)} rotateY(${-view.ry}deg) rotateX(${view.rx}deg)`,
      }}
    >
      <span
        className={cn(
          "block whitespace-nowrap rounded-xs border px-1.5 py-px font-mono text-[10.5px] font-semibold leading-4",
          tone === "ok" && "border-ink/30 bg-raised text-ink",
          tone === "ask" && "border-dashed border-accent bg-raised text-accent",
          tone === "warn" && "border-danger bg-danger-soft text-danger",
        )}
        style={{
          transform: `scale(${labelScale})`,
          transformOrigin: align === "center" ? "center" : align === "left" ? "left center" : "right center",
          ...(color && tone === "ok" ? { borderColor: color, color } : {}),
        }}
      >
        {text}
      </span>
    </button>
  );

  const leaves: { x1: number; hinge: Hinge; swing: number }[] =
    dims.leaves === 1
      ? [{ x1: -W / 2 + FRAME_FACE, hinge: dims.hinge ?? "left", swing: dims.swing }]
      : [
          { x1: -W / 2 + FRAME_FACE, hinge: "left", swing: dims.hinge === "left" ? dims.swing : 0 },
          { x1: -W / 2 + FRAME_FACE + dims.leafW, hinge: "right", swing: dims.hinge === "right" ? dims.swing : 0 },
        ];
  const sideX = -W / 2 - C - 130;
  const openingText = door.opening ? `${OPENING_LABEL[door.opening].side} · ${OPENING_LABEL[door.opening].way}` : "открывание?";

  // дуга хода створки на полу — как на плане и на значке открывания: от петель, радиусом в створку,
  // к зрителю («наружу») или за стену («внутрь»)
  const arc = (() => {
    if (!dims.hinge) return null;
    const r = dims.leafW;
    const active = dims.hinge === "left" ? leaves[0] : leaves[leaves.length - 1];
    if (!active) return null;
    const hx = dims.hinge === "left" ? active.x1 : active.x1 + r;
    const toViewer = !dims.inward;
    const corner = (toViewer ? "borderBottom" : "borderTop") + (dims.hinge === "left" ? "Right" : "Left") + "Radius";
    return (
      <span
        className={cn("absolute border-dashed border-ink/60", toViewer ? "border-b" : "border-t", dims.hinge === "left" ? "border-r" : "border-l")}
        style={{ left: cx + px(dims.hinge === "left" ? hx : hx - r), top: px(1000 + (toViewer ? 0 : -r)), width: px(r), height: px(r), [corner]: "100%" }}
      />
    );
  })();

  const grid = px(500);
  const gridLine = "rgba(100,116,139,.22)";

  return (
    <div className="absolute inset-0" style={{ transform: `translate(${cam.pan.x}px, ${cam.pan.y}px) scale(${cam.zoom})` }}>
      <div className="absolute inset-0" style={{ perspective: 1400, perspectiveOrigin: `50% ${floorY - px(H / 2)}px` }}>
        {/* в CSS rotateX с плюсом наклоняет верх от зрителя — это взгляд снизу, поэтому высота взгляда идёт со знаком минус */}
        <div className="absolute inset-0 [transform-style:preserve-3d]" style={{ transform: `rotateX(${-view.rx}deg) rotateY(${view.ry}deg)`, transformOrigin: `${cx}px ${floorY - px(H / 2)}px` }}>
          {/* пол — сетка 500 мм: метр перед стеной и метр за ней (за стеной виден только в проёме) */}
          <div
            className="absolute"
            style={{
              left: 0,
              top: floorY,
              width: w,
              height: px(2000),
              transformOrigin: "center top",
              transform: `rotateX(90deg) translateY(${-px(1000)}px)`,
              backgroundImage: `linear-gradient(${gridLine} 1px, transparent 1px), linear-gradient(90deg, ${gridLine} 1px, transparent 1px)`,
              backgroundSize: `${grid}px ${grid}px`,
              backgroundPosition: `${cx}px 0`,
            }}
          >
            <span className="absolute inset-x-0 border-t border-ink/50" style={{ top: px(1000) }} />
            {arc}
          </div>

          {/* стена вокруг проёма; верхняя кромка — линия потолка */}
          <div className={wall} style={{ ...rect(-halfBox, 0, -W / 2, dims.ceiling), backgroundImage: HATCH }} />
          <div className={wall} style={{ ...rect(W / 2, 0, halfBox, dims.ceiling), backgroundImage: HATCH }} />
          <div className={wall} style={{ ...rect(-W / 2, top, W / 2, dims.ceiling), backgroundImage: HATCH }} />

          {/* откосы: коробка → добор → стена. Лицевая сторона смотрит внутрь проёма; с обратной (из толщи стены)
              откос не виден — иначе сверху сквозь стену просвечивала бы перемычка */}
          <div className="absolute [backface-visibility:hidden]" style={{ ...rect(-W / 2, 0, -W / 2 + D, top), transformOrigin: "left center", transform: "rotateY(90deg)" }}>
            {reveal(dims.ext.left, "left")}
          </div>
          <div className="absolute [backface-visibility:hidden]" style={{ ...rect(W / 2 - D, 0, W / 2, top), transformOrigin: "right center", transform: "rotateY(-90deg)" }}>
            {reveal(dims.ext.right, "right")}
          </div>
          <div className="absolute [backface-visibility:hidden]" style={{ ...rect(-W / 2, top - D, W / 2, top), transformOrigin: "center top", transform: "rotateX(-90deg)" }}>
            {reveal(dims.ext.top, "top")}
          </div>

          {/* коробка */}
          <div className={frame} style={{ ...rect(-W / 2, 0, -W / 2 + FRAME_FACE, top), transform: z(leafZ) }} />
          <div className={frame} style={{ ...rect(W / 2 - FRAME_FACE, 0, W / 2, top), transform: z(leafZ) }} />
          <div className={frame} style={{ ...rect(-W / 2, top - FRAME_FACE, W / 2, top), transform: z(leafZ) }} />
          {T > 0 ? <div className={frame} style={{ ...rect(-W / 2, H - FRAME_FACE, W / 2, H), transform: z(leafZ) }} /> : null}

          {/* фрамуга — выделена синим: остекление с диагоналями, как на чертеже */}
          {T > 0 ? (
            <div
              className={cn("absolute border-2", dims.guessed.transom && "border-dashed")}
              style={{
                ...rect(-TW / 2 + FRAME_FACE, H, TW / 2 - FRAME_FACE, top - FRAME_FACE),
                transform: z(leafZ - 6),
                borderColor: ELEMENT_COLOR.transom.stroke,
                background: `linear-gradient(to top right, transparent calc(50% - .5px), ${ELEMENT_COLOR.transom.stroke}66 50%, transparent calc(50% + .5px)), ${ELEMENT_COLOR.transom.fill}`,
              }}
            />
          ) : null}

          {/* полотно или две створки: белые, с контуром и филёнкой; активная приоткрыта в сторону хода */}
          {leaves.map((l) => {
            const free = l.hinge === "left" ? "right" : "left";
            return (
              <div
                key={`${l.hinge}-${dims.leaves}`}
                className="absolute border border-ink/70 bg-raised transition-transform duration-700 ease-out motion-reduce:transition-none"
                style={{
                  ...rect(l.x1, FLOOR_GAP, l.x1 + dims.leafW, FLOOR_GAP + dims.leafH),
                  transformOrigin: `${l.hinge} center`,
                  transform: `${z(leafZ)} rotateY(${swung ? l.swing : 0}deg)`,
                }}
              >
                <span className="absolute border border-ink/25" style={{ inset: Math.max(3, px(90)) }} />
                {edge ? <span className="absolute inset-y-0 border-x border-ink/30" style={{ [free]: 0, width: Math.max(2, px(14)), background: edge }} /> : null}
                {(door.hinges ? hingePos(door.hinges) : []).map((f) => (
                  <span
                    key={f}
                    className="absolute -translate-y-1/2 bg-ink/75"
                    style={{ [l.hinge]: 0, top: `${f * 100}%`, width: Math.max(2, px(14)), height: Math.max(3, px(90)) }}
                  />
                ))}
                {door.handle ? <span className="absolute bg-ink/80" style={{ [free]: px(60), bottom: px(1000 - FLOOR_GAP), width: px(150), height: Math.max(2, px(20)) }} /> : null}
                {door.cylinder ? (
                  <span className="absolute rounded-pill border border-ink/80" style={{ [free]: px(110), bottom: px(880 - FLOOR_GAP), width: Math.max(3, px(26)), height: Math.max(3, px(26)) }} />
                ) : null}
              </div>
            );
          })}

          {/* наличник — выделен оранжевым, поверх стены вокруг проёма, на свою высоту */}
          {C > 0 ? (
            <>
              {[rect(-W / 2 - C, 0, -W / 2, CT), rect(W / 2, 0, W / 2 + C, CT), rect(-W / 2 - C, CT - C, W / 2 + C, CT)].map((r, k) => (
                <div
                  key={k}
                  className={cn("absolute border-2", dims.guessed.casing && "border-dashed")}
                  style={{ ...r, transform: z(4), borderColor: ELEMENT_COLOR.casing.stroke, background: ELEMENT_COLOR.casing.fill }}
                />
              ))}
            </>
          ) : null}

          {/* размерные линии: ширина над проёмом, высота слева — с засечками, как на чертеже */}
          <div className="absolute border-t border-ink/70" style={{ ...rect(-W / 2, Math.max(top, CT) + 130, W / 2, Math.max(top, CT) + 130), transform: z(6) }}>
            <span className="absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2 rotate-45 border-l border-ink/80" style={{ height: px(110) }} />
            <span className="absolute right-0 top-0 translate-x-1/2 -translate-y-1/2 rotate-45 border-l border-ink/80" style={{ height: px(110) }} />
          </div>
          <div className="absolute border-l border-ink/70" style={{ ...rect(sideX, 0, sideX, H), transform: z(6) }}>
            <span className="absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2 rotate-45 border-t border-ink/80" style={{ width: px(110) }} />
            <span className="absolute bottom-0 left-0 -translate-x-1/2 translate-y-1/2 rotate-45 border-t border-ink/80" style={{ width: px(110) }} />
          </div>

          {/* подписи */}
          {tag("width", 0, Math.max(top, CT) + 130, dims.guessed.width ? "ширина?" : `${W}`, dims.guessed.width ? "ask" : "ok")}
          {tag("height", sideX - 40, H / 2, dims.guessed.height ? "высота?" : `${H}`, dims.guessed.height ? "ask" : "ok", "right")}
          {tag(
            "ceiling",
            -halfBox + 220,
            dims.ceiling - 110,
            dims.guessed.ceiling ? "потолок?" : `потолок ${door.ceiling_mm}`,
            dims.ceilingTooLow ? "warn" : dims.guessed.ceiling ? "ask" : "ok",
            "left",
          )}
          {dims.wall ? tag("wall", halfBox - 220, dims.ceiling - 110, `стена ${dims.wall}`, "ok", "right") : null}
          {T > 0
            ? tag(
                "transom",
                0,
                H + T / 2,
                dims.guessed.transom ? "фрамуга: высота?" : `фрамуга ${T}${door.transom_width_mm ? `×${door.transom_width_mm}` : ""}`,
                dims.guessed.transom ? "ask" : "ok",
                "center",
                ELEMENT_COLOR.transom.stroke,
              )
            : null}
          {hasExt
            ? tag(
                "extension",
                sideX - 40,
                H * 0.78,
                narrow ? (
                  <>
                    добор
                    <br />
                    {extText}
                  </>
                ) : (
                  `добор ${extText}${door.extension_height_mm ? ` · выс ${door.extension_height_mm}` : ""}`
                ),
                "ok",
                "right",
                ELEMENT_COLOR.extension.stroke,
              )
            : null}
          {C > 0
            ? tag(
                "casing",
                W / 2 + C + 90,
                H / 2,
                dims.guessed.casing ? "наличник: ширина?" : `наличник ${C}${door.casing_height_mm ? ` · выс ${door.casing_height_mm}` : ""}`,
                dims.guessed.casing ? "ask" : "ok",
                "left",
                ELEMENT_COLOR.casing.stroke,
              )
            : null}
          {tag("opening", W / 2 + C + 90, 300, openingText, door.opening ? "ok" : "ask", "left")}
          {door.hinges ? tag("opening", W / 2 + C + 90, 120, hingesLabel(door.hinges), "ok", "left") : null}
        </div>
      </div>
    </div>
  );
}

/** Легенда под эскизом: что добавлено к двери и каким цветом выделено. */
function Legend({ door }: { door: Door }) {
  const items: { label: string; color: string }[] = [];
  if (door.transom !== "none") items.push({ label: "Фрамуга", color: ELEMENT_COLOR.transom.stroke });
  if (door.casing !== "none") items.push({ label: "Наличник", color: ELEMENT_COLOR.casing.stroke });
  if ([door.extension_left_mm, door.extension_top_mm, door.extension_right_mm].some((v) => v !== null)) items.push({ label: "Добор", color: ELEMENT_COLOR.extension.stroke });
  const edge = edgeColor(door);
  if (edge) items.push({ label: "Кромка", color: edge });
  if (!items.length) return null;
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted" aria-label="Что выделено на эскизе">
      {items.map((i) => (
        <li key={i.label} className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-[2px] border border-ink/30" style={{ background: i.color }} aria-hidden="true" />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

/** «Бумага» чертежа: сетка 20/100 px поверх фона карточки. */
const PAPER: CSSProperties = {
  backgroundImage:
    "linear-gradient(rgba(100,116,139,.07) 1px, transparent 1px), linear-gradient(90deg, rgba(100,116,139,.07) 1px, transparent 1px), linear-gradient(rgba(100,116,139,.12) 1px, transparent 1px), linear-gradient(90deg, rgba(100,116,139,.12) 1px, transparent 1px)",
  backgroundSize: "20px 20px, 20px 20px, 100px 100px, 100px 100px",
};

const sceneLabel = (door: Door) => {
  const d = sceneDims(door);
  return `Эскиз двери ${d.width}×${d.height} мм${d.transomH ? `, фрамуга ${d.transomH} мм` : ""}`;
};

/* ── эскиз в карточке двери ── */

export function DoorPreview({ door, title, onFocus, className }: { door: Door; title: string; onFocus?: (field: SceneField) => void; className?: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(0);
  const [open, setOpen] = useState(false);
  const orbit = useOrbit(CAM0, { zoom: false, onTap: () => setOpen(true) });

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    setBoxW(el.clientWidth);
    const ro = new ResizeObserver(([e]) => {
      if (e) setBoxW(e.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // на телефоне сцена низкая, на широком экране кабинета — выше, чтобы дверь не терялась на стене
  const sceneH = Math.round(clamp(boxW * 0.62, 280, 380));
  const rotated = orbit.cam.view.rx !== VIEW0.rx || orbit.cam.view.ry !== VIEW0.ry;
  const warn = sceneDims(door).ceilingTooLow;

  return (
    <div className={className}>
      <div
        ref={boxRef}
        role="img"
        aria-label={sceneLabel(door)}
        className="relative touch-pan-y select-none overflow-hidden rounded-md border border-rule bg-canvas"
        style={{ height: sceneH, contain: "layout paint", ...PAPER }}
        {...orbit.handlers}
      >
        {boxW > 0 ? <DoorScene door={door} w={boxW} h={sceneH} cam={orbit.cam} onTag={onFocus} /> : null}
        <button
          type="button"
          onClick={() => setOpen(true)}
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute right-2 top-2 inline-flex min-h-8 items-center gap-1.5 rounded-pill border border-rule bg-raised/95 px-2.5 text-xs font-semibold text-ink shadow-xs hover:bg-raised"
        >
          <span aria-hidden="true">⤢</span> На весь экран
        </button>
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2 px-0.5 text-[11px] text-subtle">
        <span>Вид из коридора · нажмите на эскиз, чтобы раскрыть и покрутить</span>
        {rotated ? (
          <button type="button" onClick={orbit.reset} className="shrink-0 font-semibold text-muted hover:text-ink">
            Сбросить вид
          </button>
        ) : null}
      </div>
      <div className="mt-1.5 px-0.5">
        <Legend door={door} />
      </div>
      {warn ? <p className="mt-1 text-xs text-danger">Потолок ниже двери с фрамугой — проверьте высоту потолка или фрамуги.</p> : null}
      {open ? (
        <DoorViewer
          door={door}
          title={title}
          onClose={() => setOpen(false)}
          onFocus={(f) => {
            setOpen(false);
            onFocus?.(f);
          }}
        />
      ) : null}
    </div>
  );
}

/* ── эскиз на весь экран ── */

function DoorViewer({ door, title, onClose, onFocus }: { door: Door; title: string; onClose: () => void; onFocus?: (field: SceneField) => void }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const orbit = useOrbit({ view: { rx: 12, ry: -28 }, zoom: 1, pan: { x: 0, y: 0 } }, { zoom: true });
  const { zoomBy } = orbit;
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setSize((prev) => (prev.w === el.clientWidth && prev.h === el.clientHeight ? prev : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // колесо мыши — приближение; слушатель не пассивный, чтобы страница под эскизом не прокручивалась
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.12 : 0.9);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", onWheel);
      document.removeEventListener("keydown", onKey);
      document.documentElement.style.overflow = prev;
    };
  }, [zoomBy]);

  const fromTop = orbit.cam.view.rx > 40;
  const toolBtn = "inline-flex min-h-10 min-w-10 items-center justify-center rounded-pill border border-rule bg-raised/95 px-3 text-sm font-semibold text-ink shadow-xs hover:bg-raised";

  return (
    <div role="dialog" aria-modal="true" aria-label={`${title}: эскиз на весь экран`} className="fixed inset-0 z-50 flex flex-col bg-sunken text-ink">
      <div className="flex items-center justify-between gap-3 border-b border-rule bg-raised/95 px-4 py-2" style={{ paddingTop: "max(0.5rem, env(safe-area-inset-top))" }}>
        <div className="min-w-0">
          <div className="truncate font-display text-base font-semibold tracking-display">{title}</div>
          <div className="truncate text-[11px] text-subtle">Один палец — повернуть · два пальца — приблизить и сдвинуть · подпись — открыть поле</div>
        </div>
        <button ref={closeRef} type="button" onClick={onClose} className="inline-flex size-10 shrink-0 items-center justify-center rounded-pill text-muted hover:bg-sunken" aria-label="Закрыть">
          ✕
        </button>
      </div>
      <div ref={stageRef} role="img" aria-label={sceneLabel(door)} className="relative min-h-0 flex-1 touch-none select-none overflow-hidden overscroll-none bg-canvas" style={PAPER} {...orbit.handlers}>
        {size.w > 0 ? <DoorScene door={door} w={size.w} h={size.h} cam={orbit.cam} onTag={onFocus} sidePx={130} labelScale={1 / orbit.cam.zoom} /> : null}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2 border-t border-rule bg-raised/95 px-4 py-2" style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}>
        <div className="w-full">
          <div className="flex justify-center">
            <Legend door={door} />
          </div>
        </div>
        <button type="button" onClick={() => zoomBy(0.8)} className={toolBtn} aria-label="Отдалить">
          −
        </button>
        <button type="button" onClick={() => zoomBy(1.25)} className={toolBtn} aria-label="Приблизить">
          +
        </button>
        <button type="button" onClick={() => orbit.setView(fromTop ? { rx: 12, ry: -28 } : VIEW_TOP)} className={toolBtn} aria-pressed={fromTop}>
          {fromTop ? "Спереди" : "Сверху"}
        </button>
        <button type="button" onClick={orbit.reset} className={toolBtn}>
          Сбросить
        </button>
      </div>
    </div>
  );
}
