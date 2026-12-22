// Место плавающего окна звонка (звонилка и карточка звонка): отступы от правого и нижнего края экрана.
// Окно не должно уходить за край окна браузера — иначе за шапку его уже не схватить и не вернуть.

export type WindowPos = { right: number; bottom: number };
export type Size = { width: number; height: number };

export const WINDOW_MARGIN = 8;

/**
 * Окно целиком в видимой части экрана, не ближе `margin` к краям. Если окно больше экрана — прижимаем его к левому
 * и верхнему краю: там шапка, за которую окно перетаскивают, и кнопка «Свернуть».
 */
export function clampWindowPos(p: WindowPos, size: Size, viewport: Size, margin: number = WINDOW_MARGIN): WindowPos {
  const fit = (value: number, own: number, view: number) => {
    const max = view - own - margin; // дальше — окно уходит за левый (верхний) край
    const v = Number.isFinite(value) ? value : margin;
    return Math.round(max < margin ? max : Math.min(Math.max(v, margin), max));
  };
  return { right: fit(p.right, size.width, viewport.width), bottom: fit(p.bottom, size.height, viewport.height) };
}

/** Сохранённое в браузере место: только конечные числа в разумных пределах (мусор в localStorage — как «не двигали»). */
export function parseWindowPos(raw: unknown): WindowPos | null {
  if (!raw || typeof raw !== "object") return null;
  const { right, bottom } = raw as Record<string, unknown>;
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 100_000;
  return ok(right) && ok(bottom) ? { right, bottom } : null;
}
