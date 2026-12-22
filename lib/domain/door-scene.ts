import type { Door } from "./measurement-form";

// Геометрия 3D-эскиза двери в бланке замерщика. Чистые вычисления в миллиметрах — компонент только рисует.
// Эскиз — вид из коридора: «внутрь» — полотно уходит от зрителя, «наружу» — идёт к зрителю; петли слева или справа —
// как видит зритель (та же договорённость, что у значка открывания OpeningIcon).

/** глубина дверной коробки, мм */
export const FRAME_DEPTH = 80;
/** видимая ширина бруса коробки, мм */
export const FRAME_FACE = 35;
/** зазор полотна над полом, мм */
export const FLOOR_GAP = 10;
/** на сколько приоткрыто полотно на эскизе, градусов */
export const SWING_DEG = 34;
/** размеры-заглушки, пока замерщик ничего не ввёл (на эскизе подписаны как «ширина?») */
export const PLACEHOLDER = { width: 800, height: 2100, ceiling: 2700, transom: 350, casing: 80 } as const;

export type Hinge = "left" | "right";

export type SceneDims = {
  width: number;
  height: number;
  ceiling: number;
  /** высота фрамуги; 0 — фрамуги нет */
  transomH: number;
  /** ширина фрамуги (по умолчанию — как проём) */
  transomW: number;
  /** ширина наличника; 0 — наличника нет */
  casingW: number;
  /** верх наличника от пола: высота наличника или «над коробкой» */
  casingTop: number;
  /** высота добора (по умолчанию — до верха коробки) */
  extH: number;
  /** ширина (толщина) стены, если замерщик её указал */
  wall: number | null;
  /** какие размеры — заглушки */
  guessed: { width: boolean; height: boolean; ceiling: boolean; transom: boolean; casing: boolean };
  /** добор по сторонам; 0 — нет */
  ext: { left: number; top: number; right: number };
  /** толщина стены на эскизе: ширина стены, а если не указана — коробка + самый широкий добор */
  depth: number;
  leaves: 1 | 2;
  leafW: number;
  leafH: number;
  hinge: Hinge | null;
  inward: boolean;
  /** поворот полотна (CSS rotateY, градусы); 0 — открывание не выбрано */
  swing: number;
  /** потолок ниже двери с фрамугой — ошибка замера */
  ceilingTooLow: boolean;
  /** габарит сцены (мм) для подбора масштаба */
  sceneW: number;
  sceneH: number;
};

/** Угол поворота полотна вокруг петель: rotateY(+θ) уводит от зрителя край, лежащий справа от оси. */
export function swingDeg(hinge: Hinge, inward: boolean, deg = SWING_DEG): number {
  return (hinge === "left") === inward ? deg : -deg;
}

export function sceneDims(d: Door): SceneDims {
  const width = d.width_mm ?? PLACEHOLDER.width;
  const height = d.height_mm ?? PLACEHOLDER.height;
  const hasTransom = d.transom !== "none";
  const transomH = hasTransom ? (d.transom_height_mm ?? PLACEHOLDER.transom) : 0;
  const top = height + transomH;
  const ceilingTooLow = d.ceiling_mm !== null && d.ceiling_mm < top;
  const ceiling = Math.max(d.ceiling_mm ?? PLACEHOLDER.ceiling, top + 200);
  const hasCasing = d.casing !== "none";
  const casingW = hasCasing ? (d.casing_width_mm ?? PLACEHOLDER.casing) : 0;
  const ext = { left: d.extension_left_mm ?? 0, top: d.extension_top_mm ?? 0, right: d.extension_right_mm ?? 0 };
  const hinge: Hinge | null = d.opening ? (d.opening.startsWith("left") ? "left" : "right") : null;
  const inward = d.opening?.endsWith("_in") ?? false;
  return {
    width,
    height,
    ceiling,
    transomH,
    transomW: hasTransom ? (d.transom_width_mm ?? width) : 0,
    casingW,
    casingTop: hasCasing ? Math.max(d.casing_height_mm ?? top + casingW, casingW * 2) : 0,
    extH: d.extension_height_mm ?? top,
    wall: d.wall_width_mm,
    guessed: {
      width: d.width_mm === null,
      height: d.height_mm === null,
      ceiling: d.ceiling_mm === null,
      transom: hasTransom && d.transom_height_mm === null,
      casing: hasCasing && d.casing_width_mm === null,
    },
    ext,
    depth: Math.max(d.wall_width_mm ?? 0, FRAME_DEPTH + Math.max(ext.left, ext.top, ext.right)),
    leaves: d.leaves,
    leafW: (width - 2 * FRAME_FACE) / d.leaves,
    leafH: height - FRAME_FACE - FLOOR_GAP,
    hinge,
    inward,
    swing: hinge ? swingDeg(hinge, inward) : 0,
    ceilingTooLow,
    sceneW: width + 2 * casingW + 1300,
    sceneH: ceiling + 250,
  };
}

export type Finish = { kind: "oak" | "walnut" | "bamboo" | "pvc" | "primer" | "paint" | "mirror" | "none"; color: string | null };

/** Несколько популярных цветов RAL — чтобы «Покраска, RAL 9005» на эскизе была чёрной, а не условно-серой. */
const RAL: Record<string, string> = {
  "9003": "#f4f4f4",
  "9010": "#f1ede4",
  "9016": "#f7f7f5",
  "9001": "#e9e0d2",
  "9005": "#0e0e10",
  "7016": "#383e42",
  "7021": "#2f3234",
  "7024": "#474a51",
  "7035": "#cbd0cc",
  "7040": "#9da3a6",
  "1013": "#e3d9c6",
  "5003": "#1f3855",
  "6005": "#114232",
  "3005": "#5e2028",
};

/** Чем покрыть полотно на эскизе. Если отмечено несколько покрытий, показываем то, что видно снаружи. */
export function leafFinish(d: Door): Finish {
  const has = (c: Door["coatings"][number]) => d.coatings.includes(c);
  const code = d.code ?? "";
  if (has("mirror")) return { kind: "mirror", color: null };
  if (has("veneer")) return { kind: /орех|венге|сер|граф|т[её]мн|wenge|walnut|gr[ae]y/i.test(code) ? "walnut" : "oak", color: null };
  if (has("bamboo")) return { kind: "bamboo", color: null };
  if (has("pvc")) return { kind: "pvc", color: null };
  if (has("paint")) {
    const ral = /\b(\d{4})\b/.exec(code)?.[1];
    return { kind: "paint", color: (ral && RAL[ral]) ?? "#cfcac1" };
  }
  if (has("primer")) return { kind: "primer", color: null };
  return { kind: "none", color: null };
}
