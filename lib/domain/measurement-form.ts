import { z } from "zod";

// Цифровой бланк замерщика DEMO — те же поля, что на бумажном бланке (по каждой двери).
// Та же структура проверяется базой (app.valid_measurement_doors) — на любом пути записи.

export const OPENINGS = ["left_in", "right_in", "left_out", "right_out"] as const;
export type Opening = (typeof OPENINGS)[number];

/** Подписи как на бланке: «Левое/Внутрь/Реверс» и т. д. */
export const OPENING_LABEL: Record<Opening, { side: string; way: string; kind: string }> = {
  left_in: { side: "Левое", way: "внутрь", kind: "реверс" },
  right_in: { side: "Правое", way: "внутрь", kind: "реверс" },
  left_out: { side: "Левое", way: "наружу", kind: "простое" },
  right_out: { side: "Правое", way: "наружу", kind: "простое" },
};

/** Створки: одна или две (двустворчатая — на бланке замерщик рисует полотно из двух половин). */
export const LEAVES = [1, 2] as const;
export const LEAVES_LABEL: Record<(typeof LEAVES)[number], string> = { 1: "Одна", 2: "Две" };

export const TRANSOMS = ["none", "one_sided", "two_sided"] as const;
export const TRANSOM_LABEL: Record<(typeof TRANSOMS)[number], string> = { none: "Нет", one_sided: "Односторонняя", two_sided: "Двухсторонняя" };

export const CASINGS = ["none", "one_side", "both_sides"] as const;
export const CASING_LABEL: Record<(typeof CASINGS)[number], string> = { none: "Нет", one_side: "С одной стороны", both_sides: "С двух сторон" };
/** Обычные ширины наличника; на бумажных бланках почти всегда 100. */
export const CASING_WIDTH_PRESETS = [70, 80, 100] as const;

export const EDGES = ["aluminum", "veneer", "enamel"] as const;
export const EDGE_LABEL: Record<(typeof EDGES)[number], string> = { aluminum: "Алюминиевая", veneer: "Шпон", enamel: "Эмаль" };

export const EDGE_COLORS = ["black", "gray", "gold", "champagne"] as const;
export const EDGE_COLOR_LABEL: Record<(typeof EDGE_COLORS)[number], string> = { black: "чёрный", gray: "серый", gold: "золото", champagne: "шампань" };

export const COATINGS = ["veneer", "pvc", "primer", "paint", "mirror", "bamboo"] as const;
export const COATING_LABEL: Record<(typeof COATINGS)[number], string> = {
  veneer: "Шпон",
  pvc: "ПВХ плёнка",
  primer: "Грунт под покраску",
  paint: "Покраска",
  mirror: "Зеркало",
  bamboo: "Бамбук",
};

/** Петли: обычно 2–4 кнопками, больше — числом (тяжёлое или высокое полотно). */
export const HINGE_PRESETS = [2, 3, 4] as const;
export const HINGES_MAX = 20;

/** Фото и файлы двери (снимки проёма, стены, эскиз): id файлов сделки, не больше стольких на дверь. */
export const DOOR_FILES_MAX = 20;

export const HARDWARE = ["handle", "mechanism", "thumbturn", "cylinder"] as const;
export const HARDWARE_LABEL: Record<(typeof HARDWARE)[number], string> = { handle: "Ручка", mechanism: "Механизм", thumbturn: "Завертка", cylinder: "Сердцевина" };

/** Типичные сроки изготовления DEMO, дней: грунт/зеркало 7–14, винил 14–25, шпон 25–45. */
export const TERM_PRESETS = [7, 14, 25, 45] as const;

/** Подсказки для поля «Помещение». */
export const ROOM_SUGGESTIONS = ["Спальня", "Детская", "Гостиная", "Кухня", "Ванная", "Санузел", "Гардероб", "Кабинет", "Прихожая", "Коридор", "Кладовая"];

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v) && v.isWellFormed(), "Недопустимые символы")
    .transform((v) => v || null)
    .nullable();
const mm = (lo: number, hi: number, label: string) =>
  z
    .number()
    .int(`${label}: целое число миллиметров`)
    .min(lo, `${label}: не меньше ${lo} мм`)
    .max(hi, `${label}: не больше ${hi} мм`)
    .nullable();

export const doorSchema = z.strictObject({
  room: text(80),
  width_mm: mm(200, 4000, "Ширина"),
  height_mm: mm(500, 5000, "Высота"),
  ceiling_mm: mm(1500, 10000, "Потолок"),
  /** ширина (толщина) стены в проёме — от неё считают добор */
  wall_width_mm: mm(50, 1000, "Ширина стены"),
  leaves: z.union([z.literal(1), z.literal(2)]),
  opening: z.enum(OPENINGS).nullable(),
  transom: z.enum(TRANSOMS),
  /** высота фрамуги над полотном — только когда фрамуга есть */
  transom_height_mm: mm(50, 3000, "Высота фрамуги"),
  /** ширина фрамуги — если не как у проёма */
  transom_width_mm: mm(100, 4000, "Ширина фрамуги"),
  /** добор — ширина доски по сторонам проёма: на бумаге замерщик пишет числа у П-образного эскиза */
  extension_left_mm: mm(1, 1000, "Добор слева"),
  extension_top_mm: mm(1, 1000, "Добор сверху"),
  extension_right_mm: mm(1, 1000, "Добор справа"),
  /** высота (длина) доборной доски — когда добор есть */
  extension_height_mm: mm(100, 5000, "Высота добора"),
  casing: z.enum(CASINGS),
  /** ширина наличника — только когда наличник есть */
  casing_width_mm: mm(30, 300, "Ширина наличника"),
  /** высота наличника — когда наличник есть */
  casing_height_mm: mm(100, 5000, "Высота наличника"),
  hinges: z.number().int("Петли: целое число").min(1, "Петли: не меньше 1").max(HINGES_MAX, `Петли: не больше ${HINGES_MAX}`).nullable(),
  handle: z.boolean(),
  mechanism: z.boolean(),
  thumbturn: z.boolean(),
  cylinder: z.boolean(),
  edge: z.enum(EDGES).nullable(),
  edge_color: z.enum(EDGE_COLORS).nullable(),
  coatings: z.array(z.enum(COATINGS)).max(6).transform((a) => [...new Set(a)]),
  code: text(80),
  notes: text(500),
  /** фото и файлы двери — id файлов сделки (загружены к этому замеру) */
  files: z.array(z.uuid()).max(DOOR_FILES_MAX, `Не больше ${DOOR_FILES_MAX} файлов на дверь`).transform((a) => [...new Set(a)]),
});

export type Door = z.infer<typeof doorSchema>;

/** Зависимые поля: цвет — только у алюминиевой кромки, размеры фрамуги, наличника, добора — только когда они есть. */
export function normalizeDoor(d: Door): Door {
  const ext = d.extension_left_mm !== null || d.extension_top_mm !== null || d.extension_right_mm !== null;
  return {
    ...d,
    edge_color: d.edge === "aluminum" ? d.edge_color : null,
    transom_height_mm: d.transom === "none" ? null : d.transom_height_mm,
    transom_width_mm: d.transom === "none" ? null : d.transom_width_mm,
    casing_width_mm: d.casing === "none" ? null : d.casing_width_mm,
    casing_height_mm: d.casing === "none" ? null : d.casing_height_mm,
    extension_height_mm: ext ? d.extension_height_mm : null,
  };
}

export const doorsSchema = z
  .array(doorSchema)
  .max(200, "Не больше 200 дверей в одном бланке")
  .transform((doors) => doors.map(normalizeDoor));

export function emptyDoor(): Door {
  return {
    room: null,
    width_mm: null,
    height_mm: null,
    ceiling_mm: null,
    wall_width_mm: null,
    leaves: 1,
    opening: null,
    transom: "none",
    transom_height_mm: null,
    transom_width_mm: null,
    extension_left_mm: null,
    extension_top_mm: null,
    extension_right_mm: null,
    extension_height_mm: null,
    casing: "none",
    casing_width_mm: null,
    casing_height_mm: null,
    hinges: null,
    handle: false,
    mechanism: false,
    thumbturn: false,
    cylinder: false,
    edge: null,
    edge_color: null,
    coatings: [],
    code: null,
    notes: null,
    files: [],
  };
}

/** Копия двери — целиком: все размеры, фурнитура, покрытие, примечание и прикреплённые фото (те же файлы). */
export function copyDoor(d: Door): Door {
  return { ...d, coatings: [...d.coatings], files: [...d.files] };
}

/** Чего не хватает двери, чтобы отметить «Замер выполнен» (то же правило, что в базе). */
export function doorMissing(d: Door): string[] {
  return [d.width_mm === null && "ширина", d.height_mm === null && "высота", d.opening === null && "открывание"].filter(Boolean) as string[];
}

const EXT_KEYS = ["extension_left_mm", "extension_top_mm", "extension_right_mm"] as const;

/**
 * Двери из базы (jsonb) → полные объекты формы: пропущенные поля — значения по умолчанию.
 * Старый ключ extension_mm (один добор на все стороны) из ранних черновиков раскладывается по сторонам.
 */
export function parseDoors(raw: unknown): Door[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => {
    const src: Record<string, unknown> = x && typeof x === "object" ? { ...(x as Record<string, unknown>) } : {};
    if ("extension_mm" in src) {
      const v = src.extension_mm;
      delete src.extension_mm;
      if (typeof v === "number") for (const k of EXT_KEYS) src[k] ??= v;
    }
    const r = doorSchema.safeParse({ ...emptyDoor(), ...src });
    return r.success ? normalizeDoor(r.data) : emptyDoor();
  });
}

/** Добор одной строкой: «280», если со всех сторон одинаково, иначе по сторонам; null — добора нет. */
export function extensionLabel(d: Door): string | null {
  const sides = EXT_KEYS.map((k) => d[k]);
  if (sides.every((v) => v === null)) return null;
  if (sides.every((v) => v === sides[0])) return String(sides[0]);
  const f = (v: number | null) => (v === null ? "—" : String(v));
  return `Л ${f(d.extension_left_mm)} · В ${f(d.extension_top_mm)} · П ${f(d.extension_right_mm)}`;
}

/** «высота 400 × ширина 900 мм», без неизвестного: «высота 400 мм». */
function sizeLabel(h: number | null, w: number | null): string | null {
  const parts = [h !== null ? `высота ${h}` : null, w !== null ? `ширина ${w}` : null].filter(Boolean);
  return parts.length ? `${parts.join(" × ")} мм` : null;
}

export function transomLabel(d: Door): string {
  if (d.transom === "none") return TRANSOM_LABEL.none;
  return `${TRANSOM_LABEL[d.transom]}, ${sizeLabel(d.transom_height_mm, d.transom_width_mm) ?? "размер не указан"}`;
}

export function casingLabel(d: Door): string {
  if (d.casing === "none") return CASING_LABEL.none;
  const size = sizeLabel(d.casing_height_mm, d.casing_width_mm);
  return size ? `${CASING_LABEL[d.casing]}, ${size}` : CASING_LABEL[d.casing];
}

/** «5 петель», «3 петли», «1 петля». */
export function hingesLabel(n: number): string {
  const m10 = n % 10;
  const m100 = n % 100;
  const word = m10 === 1 && m100 !== 11 ? "петля" : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? "петли" : "петель";
  return `${n} ${word}`;
}

/** Коротко о двери для списков и печати: «800×2100 · левое внутрь · фрамуга 1000 · добор 280 · 3 петли · грунт». */
export function doorSummary(d: Door): string {
  const parts: string[] = [];
  if (d.width_mm && d.height_mm) parts.push(`${d.width_mm}×${d.height_mm}`);
  if (d.leaves === 2) parts.push("2 створки");
  if (d.opening) parts.push(`${OPENING_LABEL[d.opening].side.toLowerCase()} ${OPENING_LABEL[d.opening].way}`);
  if (d.wall_width_mm) parts.push(`стена ${d.wall_width_mm}`);
  if (d.transom !== "none") parts.push(`фрамуга${d.transom_height_mm ? ` ${d.transom_height_mm}` : ""}${d.transom_width_mm ? `×${d.transom_width_mm}` : ""}`);
  const ext = extensionLabel(d);
  if (ext) parts.push(`добор ${ext}${d.extension_height_mm ? `, высота ${d.extension_height_mm}` : ""}`);
  if (d.casing !== "none") parts.push(`наличник${d.casing_width_mm ? ` ${d.casing_width_mm}` : ""}${d.casing_height_mm ? `, высота ${d.casing_height_mm}` : ""}`);
  if (d.hinges) parts.push(hingesLabel(d.hinges));
  if (d.coatings.length) parts.push(d.coatings.map((c) => COATING_LABEL[c].toLowerCase()).join(", "));
  return parts.join(" · ");
}
