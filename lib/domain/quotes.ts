import { formatDateRu, plural } from "./dates";
import type { Door } from "./measurement-form";
import { fromTiyn, percentOf, toTiyn } from "./money";

// Коммерческое предложение (КП): чистая логика цен и позиций — без базы и сети, одна и та же в браузере и на сервере.
// Цены берутся из прайса (quote_price_rules), который правит руководитель; здесь — только правила подбора.

export const QUOTE_COATINGS = ["eco", "veneer", "enamel", "hidden_primer", "hidden_enamel"] as const;
export type QuoteCoating = (typeof QUOTE_COATINGS)[number];

export const QUOTE_COATING_LABEL: Record<QuoteCoating, string> = {
  eco: "Экошпон",
  veneer: "Натуральный шпон",
  enamel: "Итальянская эмаль",
  hidden_primer: "Скрытая дверь, грунт под покраску",
  hidden_enamel: "Скрытая дверь, эмаль",
};

/** Короткое имя покрытия для заголовка позиции. */
export const QUOTE_COATING_SHORT: Record<QuoteCoating, string> = {
  eco: "экошпон",
  veneer: "натуральный шпон",
  enamel: "итальянская эмаль",
  hidden_primer: "скрытая, грунт под покраску",
  hidden_enamel: "скрытая, эмаль",
};

export const QUOTE_LEAVES = [1, 2, 4] as const;
export type QuoteLeaves = (typeof QUOTE_LEAVES)[number];
export const QUOTE_LEAVES_LABEL: Record<QuoteLeaves, string> = { 1: "Одинарная", 2: "Двустворчатая", 4: "Четырёхстворчатая" };

export const DOOR_OPTIONS = ["glass", "casing_one_side", "transom_two_sided", "cnc", "alu_box"] as const;
export type DoorOption = (typeof DOOR_OPTIONS)[number];
export const DOOR_OPTION_LABEL: Record<DoorOption, string> = {
  glass: "Стекло",
  casing_one_side: "Наличник с одной стороны (без доборки)",
  transom_two_sided: "Фрамуга двусторонняя",
  cnc: "Фрезеровка ЧПУ",
  alu_box: "Алюминиевый короб",
};

/** Какие опции бывают у покрытия (по прайсу DEMO). */
export const OPTIONS_BY_COATING: Record<QuoteCoating, readonly DoorOption[]> = {
  eco: ["glass", "casing_one_side", "transom_two_sided"],
  veneer: ["glass", "casing_one_side", "transom_two_sided", "cnc"],
  enamel: ["glass", "cnc", "alu_box"],
  hidden_primer: [],
  hidden_enamel: [],
};

export const QUOTE_UNITS = ["set", "pcs", "m2", "m", "step"] as const;
export type QuoteUnit = (typeof QUOTE_UNITS)[number];
export const QUOTE_UNIT_LABEL: Record<QuoteUnit, string> = { set: "комплект", pcs: "шт", m2: "м²", m: "м", step: "ступень" };

export const HINGES = [2, 3, 4] as const;
export type Hinges = (typeof HINGES)[number];

export const QUOTE_LINES_MAX = 60;
export const QUOTE_QTY_MAX = 200;
export const QUOTE_NOTES_MAX = 600;
export const QUOTE_NAME_MAX = 120;
export const QUOTE_DETAIL_MAX = 160;
export const QUOTE_SIZE_MAX = 60;
/** имя клиента и объект на обложке КП */
export const QUOTE_CLIENT_MAX = 120;
export const QUOTE_OBJECT_MAX = 160;
/** цена строки — до 100 млн ₸, итог КП — до 1 трлн (numeric(14,2) в базе) */
export const QUOTE_PRICE_MAX_TIYN = 100_000_000_00n;
export const QUOTE_TOTAL_MAX_TIYN = 999_999_999_999_99n;

/** Реквизиты DEMO в шапке КП (одно место на все КП). */
export const QUOTE_COMPANY = {
  name: "DEMO",
  tagline: "CRM",
  phone: "+7 700 000 00 01",
  instagram: "demo_crm",
  site: "demo-crm.example",
  address: "г. Алматы, ул. Примерная, 1",
  warrantyMonths: 36,
} as const;

/** «Техническое описание конструкции» под таблицей КП (как в образце генератора КП DEMO). */
export const QUOTE_TECH_SPEC: readonly { title: string; text: string }[] = [
  { title: "Каркас", text: "LVL-брус. Используем 2 бруса вместо одного — повышенная прочность и стабильность." },
  { title: "Наполнение", text: "сотовое из МДФ (не бумага и не картон) — прочность и хорошая шумоизоляция." },
  { title: "Основа полотна", text: "на лицевые стороны каркаса устанавливается МДФ толщиной 6 мм." },
];

/** Процент в тексте КП: «70», «12,5». */
export function percentLabel(v: string): string {
  return v.replace(/\.00$/, "").replace(/(\.\d)0$/, "$1").replace(".", ",");
}

/** «21 рабочий день», «3 рабочих дня». */
export function workDaysLabel(days: number | null): string | null {
  if (days === null) return null;
  const a = days % 10;
  const b = days % 100;
  const word = a === 1 && b !== 11 ? "рабочий день" : a >= 2 && a <= 4 && (b < 12 || b > 14) ? "рабочих дня" : "рабочих дней";
  return `${days} ${word}`;
}

/** «Условия сотрудничества» в шапке страниц КП — одни и те же в PDF и в предпросмотре. */
export function quoteConditions(q: { prepaymentPercent: string; productionTermDays: number | null; validUntil: string | null }): string[] {
  const rest = String(100 - Number(q.prepaymentPercent));
  const out = [`Оплата: ${percentLabel(q.prepaymentPercent)}% предоплата, ${percentLabel(rest)}% при получении`, `Гарантия качества – ${QUOTE_COMPANY.warrantyMonths} мес`];
  const term = workDaysLabel(q.productionTermDays);
  if (term) out.push(`Срок изготовления – ${term}`);
  if (q.validUntil) out.push(`Предложение действительно до ${formatDateRu(q.validUntil)}`);
  return out;
}

/** Текст под телефоном в шапке страниц КП. */
export const QUOTE_CONTACT_TEXT = `Свяжитесь с нами по телефону ${QUOTE_COMPANY.phone} или напишите на WhatsApp, чтобы получить консультацию и индивидуальный расчет.`;

/** Вид КП: обложка и техническое описание включаются при составлении. */
export type QuoteLayout = { cover: boolean; techSpec: boolean };

// ── Прайс ──

export type PriceRuleGroup = "door" | "option" | "hardware" | "install" | "other";

export type PriceRule = {
  id: string;
  code: string;
  grp: PriceRuleGroup;
  label: string;
  coating: QuoteCoating | null;
  leaves: QuoteLeaves | null;
  maxHeightMm: number | null;
  optionCode: DoorOption | null;
  hinges: Hinges | null;
  unit: QuoteUnit;
  /** строка «225000.00» (может быть отрицательной — скидка за упрощённую комплектацию) */
  price: string;
  sort: number;
  active: boolean;
  version: number;
};

export const PRICE_GROUP_LABEL: Record<PriceRuleGroup, string> = {
  door: "Двери",
  option: "Опции к двери",
  hardware: "Фурнитура",
  install: "Установка",
  other: "Арки, перегородки, лестницы, панели",
};

// ── Дверь в КП ──

export type DoorSpec = {
  coating: QuoteCoating;
  leaves: QuoteLeaves;
  widthMm: number | null;
  heightMm: number | null;
  options: DoorOption[];
  hinges: Hinges;
  /** помещение («Спальня», «Кухня») */
  room: string | null;
  /** пометка в столбце «Размер» («доборка 40 см») */
  note: string | null;
  /**
   * Комплектация, отмеченная менеджером галочками (с 04.12.2026). Нет поля — дверь из КП до 04.12: комплектация
   * тогда выводилась сама по покрытию (legacyKit), так эти КП и показываются.
   */
  kit?: DoorKitItem[];
};

// ── Комплектация двери (галочками) ──

export const DOOR_KIT = ["alu_box_edge", "mdf_box", "dobor", "casing_two", "casing_one", "transom_one", "transom_two", "hidden_hinges"] as const;
export type DoorKitItem = (typeof DOOR_KIT)[number];

/** Как пункт комплектации написан в КП. */
export const DOOR_KIT_LABEL: Record<DoorKitItem, string> = {
  alu_box_edge: "Анодированный алюминиевый короб и кромка",
  mdf_box: "Короб МДФ",
  dobor: "Доборка",
  casing_two: "Двухсторонняя обналичка",
  casing_one: "Односторонняя обналичка",
  transom_one: "Фрамуга односторонняя",
  transom_two: "Фрамуга двусторонняя",
  hidden_hinges: "Скрытые петли",
};

/** Какие пункты комплектации бывают у покрытия. */
export function kitItemsFor(coating: QuoteCoating): readonly DoorKitItem[] {
  if (coating === "hidden_primer" || coating === "hidden_enamel") return ["alu_box_edge", "hidden_hinges"];
  if (coating === "enamel") return ["alu_box_edge", "mdf_box", "dobor", "casing_two", "casing_one", "transom_one", "transom_two"];
  return ["alu_box_edge", "dobor", "casing_two", "casing_one", "transom_one", "transom_two"];
}

/** Пары «или — или»: отметили одно — второе снимается. */
const KIT_EXCLUSIVE: readonly (readonly [DoorKitItem, DoorKitItem])[] = [
  ["alu_box_edge", "mdf_box"],
  ["casing_two", "casing_one"],
  ["transom_one", "transom_two"],
];

/** Пункты комплектации, которые меняют цену двери (опция прайса). */
const KIT_OPTION: Partial<Record<DoorKitItem, DoorOption>> = { alu_box_edge: "alu_box", casing_one: "casing_one_side", transom_two: "transom_two_sided" };
/** Опции прайса, которые выбираются только через комплектацию (отдельной галочкой в «Опциях» их нет). */
export const KIT_LINKED_OPTIONS: readonly DoorOption[] = ["alu_box", "casing_one_side", "transom_two_sided"];

/** Опция прайса за пунктом комплектации у этого покрытия (null — пункт на цену не влияет). */
export function kitOption(item: DoorKitItem, coating: QuoteCoating): DoorOption | null {
  const o = KIT_OPTION[item];
  return o && OPTIONS_BY_COATING[coating].includes(o) ? o : null;
}

/** Отметить или снять пункт: у пары «или — или» второй снимается. */
export function toggleKit(kit: readonly DoorKitItem[], item: DoorKitItem, on: boolean): DoorKitItem[] {
  if (!on) return kit.filter((k) => k !== item);
  const pair = KIT_EXCLUSIVE.find((p) => p.includes(item));
  const other = pair ? pair.find((k) => k !== item)! : null;
  return [...kit.filter((k) => k !== item && k !== other), item];
}

/**
 * Дверь с комплектацией: остаются только пункты этого покрытия (в порядке DOOR_KIT, без повторов),
 * опции цены из комплектации — по отмеченным пунктам; остальные опции (стекло, ЧПУ) — как были.
 */
export function withKit(spec: DoorSpec, kit: readonly DoorKitItem[]): DoorSpec {
  const allowed = kitItemsFor(spec.coating);
  const k = DOOR_KIT.filter((i) => kit.includes(i) && allowed.includes(i));
  const linked = k.map((i) => kitOption(i, spec.coating)).filter((o): o is DoorOption => o !== null);
  const other = spec.options.filter((o) => !KIT_LINKED_OPTIONS.includes(o));
  return { ...spec, kit: k, options: [...other, ...linked] };
}

/** Комплектация, которая раньше (до 04.12) выводилась сама, — для КП без отмеченной комплектации. */
export function legacyKit(spec: DoorSpec): DoorKitItem[] {
  if (spec.coating.startsWith("hidden")) return ["alu_box_edge", "hidden_hinges"];
  if (spec.coating === "enamel") return [spec.options.includes("alu_box") ? "alu_box_edge" : "mdf_box", "dobor", "casing_two"];
  return [
    "alu_box_edge",
    ...(spec.options.includes("casing_one_side") ? (["casing_one"] as const) : (["dobor", "casing_two"] as const)),
    spec.options.includes("transom_two_sided") ? "transom_two" : "transom_one",
  ];
}

/** Петли по высоте полотна: до 1900 — 2, до 2500 — 3, выше — 4 (менеджер может поменять). */
export function hingesForHeight(heightMm: number | null): Hinges {
  if (heightMm === null) return 3;
  if (heightMm <= 1900) return 2;
  if (heightMm <= 2500) return 3;
  return 4;
}

/** Покрытие из бланка замера / пожеланий → покрытие прайса. Зеркало и бамбук — ближайшее с пометкой. */
export function coatingFromMeasurement(coatings: readonly string[]): { coating: QuoteCoating; note: string | null } {
  const has = (c: string) => coatings.includes(c);
  if (has("veneer")) return { coating: "veneer", note: null };
  if (has("paint")) return { coating: "enamel", note: null };
  if (has("primer")) return { coating: "hidden_primer", note: null };
  if (has("bamboo")) return { coating: "hidden_primer", note: "бамбук" };
  if (has("mirror")) return { coating: "eco", note: "зеркало" };
  return { coating: "eco", note: null };
}

/** Дверь из бланка замера или пожелания → позиция КП: покрытие, полотна, размеры, петли, помещение. */
export function doorSpecFromDoor(d: Door): DoorSpec {
  const { coating, note } = coatingFromMeasurement(d.coatings);
  const leaves: QuoteLeaves = d.leaves === 2 ? 2 : 1;
  // заметки замерщика в КП не попадают (это служебный текст); пометка — только от покрытия (бамбук, зеркало).
  // Комплектацию и опции менеджер отмечает сам галочками — сами они не подставляются (с 04.12.2026).
  return {
    coating,
    leaves,
    widthMm: d.width_mm,
    heightMm: d.height_mm,
    options: [],
    kit: [],
    // в прайсе комплекты фурнитуры на 2, 3 и 4 петли; в бланке замерщик может указать любое число (с 18.11) —
    // больше 4 берём комплект на 4 (менеджер поправит цену), меньше 2 или не указано — по высоте полотна
    hinges: d.hinges === 2 || d.hinges === 3 || d.hinges === 4 ? d.hinges : d.hinges !== null && d.hinges > 4 ? 4 : hingesForHeight(d.height_mm),
    room: d.room ? cut(d.room, 60) : null,
    note,
  };
}

/** Обрезка по символам (не по кодовым единицам): эмодзи не ломаются. */
export function cut(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

export function emptyDoorSpec(): DoorSpec {
  return { coating: "eco", leaves: 1, widthMm: 800, heightMm: 2100, options: [], hinges: 3, room: null, note: null, kit: [] };
}

/**
 * Ценовой диапазон по высоте: ближайшая ступень прайса не ниже высоты двери. Без высоты или выше последней ступени
 * цена не определена — менеджер впишет сам (молча брать самую дешёвую ступень нельзя).
 */
export function doorBaseRule(rules: readonly PriceRule[], spec: Pick<DoorSpec, "coating" | "leaves" | "heightMm">): PriceRule | null {
  if (spec.heightMm === null) return null;
  const tiers = rules
    .filter((r) => r.active && r.grp === "door" && r.coating === spec.coating && r.leaves === spec.leaves && r.maxHeightMm !== null)
    .sort((a, b) => a.maxHeightMm! - b.maxHeightMm!);
  return tiers.find((r) => r.maxHeightMm! >= spec.heightMm!) ?? null;
}

export function optionRule(rules: readonly PriceRule[], spec: Pick<DoorSpec, "coating" | "leaves">, option: DoorOption): PriceRule | null {
  const match = rules.filter((r) => r.active && r.grp === "option" && r.optionCode === option && r.coating === spec.coating);
  return match.find((r) => r.leaves === spec.leaves) ?? match.find((r) => r.leaves === null) ?? null;
}

export function hardwareRule(rules: readonly PriceRule[], hinges: Hinges): PriceRule | null {
  return rules.find((r) => r.active && r.grp === "hardware" && r.hinges === hinges) ?? null;
}

export function ruleByCode(rules: readonly PriceRule[], code: string): PriceRule | null {
  return rules.find((r) => r.active && r.code === code) ?? null;
}

export type DoorPrice = { price: string | null; base: PriceRule | null; options: { option: DoorOption; rule: PriceRule | null }[] };

/**
 * Цена двери по прайсу: ступень по высоте + опции. null — прайс не знает такую дверь или выбранную опцию
 * для этого числа полотен (менеджер впишет цену сам; опция без цены в КП бесплатной не уходит).
 */
export function priceDoor(rules: readonly PriceRule[], spec: DoorSpec): DoorPrice {
  const base = doorBaseRule(rules, spec);
  const options = spec.options.map((option) => ({ option, rule: optionRule(rules, spec, option) }));
  if (!base || options.some((o) => !o.rule)) return { price: null, base, options };
  let total = toTiyn(base.price);
  for (const o of options) total += toTiyn(o.rule!.price);
  return { price: fromTiyn(total < 0n ? 0n : total), base, options };
}

// ── Позиции КП ──

export type QuoteLine =
  | { kind: "door"; spec: DoorSpec; qty: number; price: string; /** фурнитура идёт к этой двери (отдельной строкой) */ hardware: boolean }
  | { kind: "item"; name: string; details: string[]; size: string | null; qty: number; unit: QuoteUnit; price: string; code: string | null };

export type LineView = { name: string; details: string[]; size: string | null; sizeNote: string | null; qty: number; unit: QuoteUnit; price: string; total: string };

function mm(n: number | null): string {
  return n === null ? "—" : String(n);
}

/** Формулировки КП DEMO (как в фирменном макете): покрытие и комплектация по виду отделки. */
const COATING_TEXT: Record<QuoteCoating, string> = {
  eco: "Итальянское виниловое покрытие (Экошпон)",
  veneer: "Натуральный шпон (покрытый премиальной итальянской морилкой и лаком высшего сорта)",
  enamel: "Итальянская эмаль (Трёхслойное покрытие эмалью высшего сорта)",
  hidden_primer: "Грунт (под покраску)",
  hidden_enamel: "Итальянская эмаль (Трёхслойное покрытие эмалью высшего сорта)",
};

/** Как позиция двери выглядит в таблице КП: название, подпункты, размер «высота*ширина» и подпись к размеру. */
export function doorLineView(spec: DoorSpec, hardware = true): { name: string; details: string[]; size: string; sizeNote: string | null } {
  const hidden = spec.coating.startsWith("hidden");
  const leaves = spec.leaves === 1 ? "Одинарная" : spec.leaves === 2 ? "Двустворчатая" : "Четырёхстворчатая";
  const name = hidden ? `Скрытая дверь (${leaves})` : `${leaves} дверь`;
  const legacy = spec.kit === undefined;
  const parts: string[] = [];
  if (!legacy) {
    for (const k of spec.kit!) parts.push(DOOR_KIT_LABEL[k]);
  } else if (hidden) {
    parts.push("Анодированный алюминиевый короб и кромка", "Скрытые петли");
  } else if (spec.coating === "enamel") {
    parts.push(spec.options.includes("alu_box") ? "Анодированный алюминиевый короб и кромка" : "Короб МДФ", "Доборка", "Двусторонний обналичник");
    if (spec.options.includes("cnc")) parts.push("ЧПУ узоры");
  } else {
    parts.push("Анодированный алюминиевый короб и кромка");
    if (spec.options.includes("casing_one_side")) parts.push("Односторонняя обналичка");
    else parts.push("Доборка", "Двухсторонняя обналичка");
    parts.push(spec.options.includes("transom_two_sided") ? "Фрамуга двусторонняя" : "Фрамуга односторонняя");
  }
  const features: string[] = [];
  if (spec.options.includes("glass")) features.push("Стекло");
  // ЧПУ: в старых КП у эмали — в комплектации, у шпона — в особенностях; в новых — в особенностях у всех
  if (spec.options.includes("cnc") && (!legacy || spec.coating === "veneer")) features.push("ЧПУ узоры");
  if (!features.length) features.push("Реверсивная толщина полотна 58 мм");
  // комплектация не отмечена — строки нет (сама она не подставляется)
  const details = [`Покрытие: ${COATING_TEXT[spec.coating]}`, ...(parts.length ? [`Комплектация: ${parts.join(" / ")}`] : []), `Особенности: ${features.join(" / ")}`];
  if (!hardware) details.push("Без фурнитуры");
  const noteParts = [spec.room, spec.note].filter((x): x is string => Boolean(x));
  return { name, details, size: `${mm(spec.heightMm)}*${mm(spec.widthMm)}`, sizeNote: noteParts.length ? noteParts.join(" · ") : null };
}

export function lineTotal(price: string, qty: number): string {
  return fromTiyn(toTiyn(price) * BigInt(qty));
}

export function lineView(line: QuoteLine): LineView {
  if (line.kind === "door") {
    const v = doorLineView(line.spec, line.hardware);
    return { ...v, qty: line.qty, unit: "set", price: line.price, total: lineTotal(line.price, line.qty) };
  }
  return { name: line.name, details: line.details, size: line.size, sizeNote: null, qty: line.qty, unit: line.unit, price: line.price, total: lineTotal(line.price, line.qty) };
}

export type QuoteTotals = { subtotal: string; discountAmount: string; total: string };

/** Итоги: сумма позиций, скидка в процентах (округление до тиына «половина вверх», как в базе), к оплате. */
export function quoteTotals(lines: readonly QuoteLine[], discountPercent: string | number): QuoteTotals {
  let sum = 0n;
  for (const l of lines) sum += toTiyn(lineTotal(l.price, l.qty));
  const subtotal = fromTiyn(sum);
  const discountAmount = percentOf(subtotal, discountPercent);
  return { subtotal, discountAmount, total: fromTiyn(sum - toTiyn(discountAmount)) };
}

/**
 * Фурнитура (по дверям с галочкой «фурнитура») и установка — отдельными строками по числу дверей: так клиент видит,
 * из чего сложилась сумма. Строка прайса убрана — строки нет (бесплатно в КП ничего не попадает).
 */
/** Состав комплекта фурнитуры в КП. */
export function hardwareDetails(hinges: Hinges): string[] {
  return ["Ручка", `${hinges} скрытые петли`, "Магнитный механизм", "Завертка / Сердцевина", "Итальянская фурнитура"];
}

export function serviceLines(rules: readonly PriceRule[], doors: readonly Extract<QuoteLine, { kind: "door" }>[], withInstall: boolean): QuoteLine[] {
  const out: QuoteLine[] = [];
  const byHinges = new Map<Hinges, number>();
  for (const d of doors) if (d.hardware) byHinges.set(d.spec.hinges, (byHinges.get(d.spec.hinges) ?? 0) + d.qty);
  for (const h of HINGES) {
    const qty = byHinges.get(h);
    const rule = hardwareRule(rules, h);
    if (!qty || !rule) continue;
    out.push({ kind: "item", name: "Фурнитура", details: hardwareDetails(h), size: null, qty, unit: "set", price: rule.price, code: rule.code });
  }
  const sets = doors.reduce((n, d) => n + d.qty, 0);
  const install = ruleByCode(rules, "install.door");
  if (withInstall && sets > 0 && install) {
    out.push({ kind: "item", name: install.label, details: [], size: null, qty: sets, unit: "set", price: install.price, code: install.code });
  }
  return out;
}

/** Цена строки прайса для показа: «+25 000» / «−30 000». */
export function signedPrice(price: string, format: (v: string) => string): string {
  return price.startsWith("-") ? `−${format(price.slice(1))}` : `+${format(price)}`;
}

export function quoteNumber(dealNumber: number, seq: number): string {
  return `${dealNumber}-${seq}`;
}

export function quoteTitle(dealNumber: number, seq: number): string {
  return `КП № ${quoteNumber(dealNumber, seq)}`;
}

export function quoteFilename(dealNumber: number, seq: number): string {
  return `DEMO_KP_${dealNumber}-${seq}.pdf`;
}

export function doorsCount(lines: readonly QuoteLine[]): number {
  return lines.reduce((n, l) => n + (l.kind === "door" ? l.qty : 0), 0);
}

export function doorsCountLabel(n: number): string {
  return `${n} ${plural(n, "дверь", "двери", "дверей")}`;
}

export function validUntilLabel(iso: string | null): string | null {
  return iso ? formatDateRu(iso) : null;
}
