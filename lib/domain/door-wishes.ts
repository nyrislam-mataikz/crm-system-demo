import { z } from "zod";
import { plural } from "./dates";
import {
  COATING_LABEL,
  EDGE_COLOR_LABEL,
  EDGE_LABEL,
  HARDWARE,
  HARDWARE_LABEL,
  OPENING_LABEL,
  TRANSOM_LABEL,
  doorSchema,
  emptyDoor,
  normalizeDoor,
  parseDoors,
  type Door,
} from "./measurement-form";

// Пожелания клиента по дверям: менеджер записывает со слов клиента, что тот хочет. Не замер — все поля необязательные.
// Одна запись — группа одинаковых дверей с количеством. Описание двери — того же вида, что в бланке замерщика.

export const WISH_QTY_MAX = 99;
/** Частые размеры — нажать вместо того, чтобы печатать. */
export const WISH_WIDTH_PRESETS = [600, 700, 800, 900] as const;
export const WISH_HEIGHT_PRESETS = [2000, 2100, 2400, 2700, 3000] as const;

export const wishQty = z.int("Количество — целое число").min(1, "Количество — от 1").max(WISH_QTY_MAX, `Количество — до ${WISH_QTY_MAX}`);
/** Дверь пожелания: та же схема, что в бланке замера; зависимые поля чистятся (цвет — только у алюминиевой кромки и т. п.). */
export const wishDoor = doorSchema.transform(normalizeDoor);

export type DoorWishDTO = {
  id: string;
  qty: number;
  door: Door;
  createdBy: string;
  creatorName: string | null;
  updatedAt: string;
  version: number;
};

export function emptyWish(): { qty: number; door: Door } {
  return { qty: 1, door: emptyDoor() };
}

/** Описание двери из базы → полный объект формы (пропущенные поля — по умолчанию). */
export function parseWishDoor(raw: unknown): Door {
  return parseDoors([raw])[0] ?? emptyDoor();
}

/** Сколько дверей всего по пожеланиям. */
export function wishesTotalQty(wishes: readonly { qty: number }[]): number {
  return wishes.reduce((s, w) => s + w.qty, 0);
}

export function doorsWord(n: number): string {
  return `${n} ${plural(n, "дверь", "двери", "дверей")}`;
}

/**
 * Коротко о пожелании одной строкой (помещение и примечание показываются отдельно):
 * «3 шт · 800×2100 · левое внутрь · шпон · ручка, механизм».
 */
export function wishSummary(qty: number, d: Door): string {
  const parts: string[] = [];
  if (qty > 1) parts.push(`${qty} шт`);
  if (d.width_mm && d.height_mm) parts.push(`${d.width_mm}×${d.height_mm}`);
  else if (d.width_mm) parts.push(`ширина ${d.width_mm}`);
  else if (d.height_mm) parts.push(`высота ${d.height_mm}`);
  if (d.ceiling_mm) parts.push(`потолок ${d.ceiling_mm}`);
  if (d.leaves === 2) parts.push("2 створки");
  if (d.opening) parts.push(`${OPENING_LABEL[d.opening].side.toLowerCase()} ${OPENING_LABEL[d.opening].way}`);
  if (d.coatings.length) parts.push(d.coatings.map((c) => COATING_LABEL[c].toLowerCase()).join(", "));
  if (d.code) parts.push(d.code);
  if (d.edge) parts.push(`кромка ${EDGE_LABEL[d.edge].toLowerCase()}${d.edge_color ? ` (${EDGE_COLOR_LABEL[d.edge_color]})` : ""}`);
  if (d.transom !== "none") parts.push(`фрамуга ${TRANSOM_LABEL[d.transom].toLowerCase()}${d.transom_height_mm ? ` ${d.transom_height_mm}` : ""}`);
  if (d.casing !== "none") parts.push(`наличник${d.casing_width_mm ? ` ${d.casing_width_mm}` : ""}`);
  const hw = HARDWARE.filter((k) => d[k]).map((k) => HARDWARE_LABEL[k].toLowerCase());
  if (hw.length) parts.push(hw.join(", "));
  if (d.hinges) parts.push(`${d.hinges} петли`);
  return parts.join(" · ");
}

/**
 * По телефону размеры часто записывают в сантиметрах («80 на 210»). Если число меньше нижней границы поля,
 * но в десять раз больше в неё попадает — это сантиметры, переводим в миллиметры: 80 → 800, 210 → 2100.
 */
export function cmToMm(v: number | null, min: number): number | null {
  if (v === null) return null;
  return v < min && v * 10 >= min ? v * 10 : v;
}

/** Нижние границы полей (как в бланке замера) — для перевода сантиметров. */
export const WISH_MM_MIN = { width_mm: 200, height_mm: 500, ceiling_mm: 1500 } as const;

/** Перед сохранением: сантиметры → миллиметры во всех размерах. */
export function normalizeWishSizes(d: Door): Door {
  return {
    ...d,
    width_mm: cmToMm(d.width_mm, WISH_MM_MIN.width_mm),
    height_mm: cmToMm(d.height_mm, WISH_MM_MIN.height_mm),
    ceiling_mm: cmToMm(d.ceiling_mm, WISH_MM_MIN.ceiling_mm),
  };
}

/** Заполнены ли «дополнительные» параметры (тогда блок «Ещё» сразу раскрыт). */
export function wishExtrasFilled(d: Door): string[] {
  return [
    d.leaves === 2 && "створки",
    d.transom !== "none" && "фрамуга",
    d.casing !== "none" && "наличник",
    d.edge !== null && "кромка",
    HARDWARE.some((k) => d[k]) && "фурнитура",
    d.hinges !== null && "петли",
    d.ceiling_mm !== null && "потолок",
    d.code !== null && "код цвета",
  ].filter(Boolean) as string[];
}
