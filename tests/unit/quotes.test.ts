import { describe, expect, it } from "vitest";
import {
  coatingFromMeasurement,
  doorBaseRule,
  doorLineView,
  doorSpecFromDoor,
  hardwareDetails,
  hingesForHeight,
  legacyKit,
  lineView,
  priceDoor,
  quoteTotals,
  serviceLines,
  toggleKit,
  withKit,
  type DoorSpec,
  type PriceRule,
  type QuoteLine,
} from "@/lib/domain/quotes";
import { emptyDoor } from "@/lib/domain/measurement-form";
import { createQuoteSchema } from "@/lib/validation/quotes";

const rule = (p: Partial<PriceRule> & Pick<PriceRule, "code" | "grp" | "price">): PriceRule => ({
  id: p.code,
  label: p.code,
  coating: null,
  leaves: null,
  maxHeightMm: null,
  optionCode: null,
  hinges: null,
  unit: "set",
  sort: 0,
  active: true,
  version: 1,
  ...p,
});

const RULES: PriceRule[] = [
  rule({ code: "door.1.eco.2100", grp: "door", coating: "eco", leaves: 1, maxHeightMm: 2100, price: "225000.00" }),
  rule({ code: "door.1.eco.2300", grp: "door", coating: "eco", leaves: 1, maxHeightMm: 2300, price: "235000.00" }),
  rule({ code: "door.1.eco.3000", grp: "door", coating: "eco", leaves: 1, maxHeightMm: 3000, price: "300000.00" }),
  rule({ code: "door.2.eco.2300", grp: "door", coating: "eco", leaves: 2, maxHeightMm: 2300, price: "490000.00" }),
  rule({ code: "opt.glass.1.eco", grp: "option", coating: "eco", leaves: 1, optionCode: "glass", price: "25000.00" }),
  rule({ code: "opt.casing_one_side.1.eco", grp: "option", coating: "eco", leaves: 1, optionCode: "casing_one_side", price: "-30000.00" }),
  rule({ code: "hw.hinges.2", grp: "hardware", hinges: 2, price: "36000.00" }),
  rule({ code: "hw.hinges.3", grp: "hardware", hinges: 3, price: "44000.00" }),
  rule({ code: "install.door", grp: "install", price: "50000.00" }),
  rule({ code: "door.1.veneer.2100", grp: "door", coating: "veneer", leaves: 1, maxHeightMm: 2100, price: "450000.00", active: false }),
];

const spec = (p: Partial<DoorSpec> = {}): DoorSpec => ({ coating: "eco", leaves: 1, widthMm: 800, heightMm: 2100, options: [], hinges: 3, room: null, note: null, ...p });

describe("КП: цена двери по прайсу", () => {
  it("ступень по высоте: ближайшая не ниже высоты двери", () => {
    expect(doorBaseRule(RULES, spec({ heightMm: 2000 }))?.code).toBe("door.1.eco.2100");
    expect(doorBaseRule(RULES, spec({ heightMm: 2100 }))?.code).toBe("door.1.eco.2100");
    expect(doorBaseRule(RULES, spec({ heightMm: 2101 }))?.code).toBe("door.1.eco.2300");
    expect(doorBaseRule(RULES, spec({ heightMm: 2900 }))?.code).toBe("door.1.eco.3000");
    expect(doorBaseRule(RULES, spec({ heightMm: 3001 }))).toBeNull();
  });
  it("без высоты цены нет — самая дешёвая ступень молча не берётся", () => {
    expect(doorBaseRule(RULES, spec({ heightMm: null }))).toBeNull();
    expect(priceDoor(RULES, spec({ heightMm: null })).price).toBeNull();
  });
  it("опции прибавляются и вычитаются; убранные строки прайса не участвуют", () => {
    expect(priceDoor(RULES, spec({ options: ["glass"] })).price).toBe("250000.00");
    expect(priceDoor(RULES, spec({ options: ["glass", "casing_one_side"] })).price).toBe("220000.00");
    expect(priceDoor(RULES, spec({ coating: "veneer" })).price).toBeNull();
    expect(priceDoor(RULES, spec({ leaves: 2, heightMm: 2200 })).price).toBe("490000.00");
  });
  it("опция без цены для этого числа полотен — дверь без цены (бесплатно в КП не уходит)", () => {
    const r = priceDoor(RULES, spec({ leaves: 2, heightMm: 2200, options: ["casing_one_side"] }));
    expect(r.price).toBeNull();
    expect(r.base?.code).toBe("door.2.eco.2300");
  });
  it("петли по высоте", () => {
    expect(hingesForHeight(1800)).toBe(2);
    expect(hingesForHeight(2100)).toBe(3);
    expect(hingesForHeight(2700)).toBe(4);
    expect(hingesForHeight(null)).toBe(3);
  });
});

describe("КП: из бланка замера", () => {
  it("покрытие, полотна, размеры и помещение переносятся; заметки замерщика — нет; комплектация и опции — не сами", () => {
    const d = { ...emptyDoor(), coatings: ["veneer" as const], leaves: 2 as const, width_mm: 1400, height_mm: 2400, casing: "one_side" as const, transom: "two_sided" as const, room: "Зал", hinges: null, notes: "служебная заметка" };
    const s = doorSpecFromDoor(d);
    expect(s).toMatchObject({ coating: "veneer", leaves: 2, widthMm: 1400, heightMm: 2400, hinges: 3, room: "Зал", note: null });
    // с 04.12 комплектацию менеджер отмечает галочками — из бланка она сама не подставляется
    expect(s.options).toEqual([]);
    expect(s.kit).toEqual([]);
  });
  it("бамбук и зеркало — ближайшее покрытие с пометкой", () => {
    expect(coatingFromMeasurement(["bamboo"])).toEqual({ coating: "hidden_primer", note: "бамбук" });
    expect(coatingFromMeasurement(["mirror"])).toEqual({ coating: "eco", note: "зеркало" });
    expect(coatingFromMeasurement([])).toEqual({ coating: "eco", note: null });
  });
  it("строка КП: название, комплектация, размер — формулировки фирменного КП", () => {
    const v = doorLineView(spec({ options: ["glass"], room: "Кухня", note: "доборка 40 см" }));
    expect(v.name).toBe("Одинарная дверь");
    expect(v.size).toBe("2100*800");
    expect(v.sizeNote).toBe("Кухня · доборка 40 см");
    expect(v.details).toEqual([
      "Покрытие: Итальянское виниловое покрытие (Экошпон)",
      "Комплектация: Анодированный алюминиевый короб и кромка / Доборка / Двухсторонняя обналичка / Фрамуга односторонняя",
      "Особенности: Стекло",
    ]);
    expect(doorLineView(spec()).details[2]).toBe("Особенности: Реверсивная толщина полотна 58 мм");
    expect(doorLineView(spec(), false).details[3]).toBe("Без фурнитуры");
    const hidden = doorLineView(spec({ coating: "hidden_primer", options: [] }));
    expect(hidden.name).toBe("Скрытая дверь (Одинарная)");
    expect(hidden.details[1]).toBe("Комплектация: Анодированный алюминиевый короб и кромка / Скрытые петли");
    const enamel = doorLineView(spec({ coating: "enamel", leaves: 2, options: ["cnc"] }));
    expect(enamel.name).toBe("Двустворчатая дверь");
    expect(enamel.details[1]).toBe("Комплектация: Короб МДФ / Доборка / Двусторонний обналичник / ЧПУ узоры");
    expect(hardwareDetails(3)).toEqual(["Ручка", "3 скрытые петли", "Магнитный механизм", "Завертка / Сердцевина", "Итальянская фурнитура"]);
  });
});

describe("КП: фурнитура, установка, итоги", () => {
  const doors: Extract<QuoteLine, { kind: "door" }>[] = [
    { kind: "door", spec: spec({ hinges: 3 }), qty: 2, price: "225000.00", hardware: true },
    { kind: "door", spec: spec({ hinges: 2, heightMm: 1800 }), qty: 1, price: "225000.00", hardware: true },
  ];
  it("фурнитура группируется по числу петель, установка — по числу дверей", () => {
    const s = serviceLines(RULES, doors, true);
    expect(s.map((l) => (l.kind === "item" ? [l.code, l.qty, l.price] : null))).toEqual([
      ["hw.hinges.2", 1, "36000.00"],
      ["hw.hinges.3", 2, "44000.00"],
      ["install.door", 3, "50000.00"],
    ]);
    expect(serviceLines(RULES, doors, false)).toHaveLength(2);
    // дверь без фурнитуры в фурнитуру не считается; строка прайса убрана — строки нет
    expect(serviceLines(RULES, [{ ...doors[0]!, hardware: false }], false)).toHaveLength(0);
    expect(serviceLines(RULES.filter((r) => r.code !== "hw.hinges.3"), doors, false).map((l) => (l.kind === "item" ? l.code : null))).toEqual(["hw.hinges.2"]);
  });
  it("скидка считается в тиынах с округлением «половина вверх», как в базе", () => {
    const lines: QuoteLine[] = [...doors, ...serviceLines(RULES, doors, true)];
    const t = quoteTotals(lines, "10");
    // 675000 + 36000 + 88000 + 150000 = 949000
    expect(t.subtotal).toBe("949000.00");
    expect(t.discountAmount).toBe("94900.00");
    expect(t.total).toBe("854100.00");
    expect(quoteTotals([{ kind: "item", name: "x", details: [], size: null, qty: 3, unit: "pcs", price: "33.33", code: null }], "7.5").discountAmount).toBe("7.50");
    expect(lineView(lines[0]!).total).toBe("450000.00");
  });
});

describe("КП: схема входа", () => {
  const base = { dealId: "00000000-0000-4000-8000-000000000001", discountPercent: "0", notes: null, validUntil: null };
  it("принимает позиции двери и свои, отбрасывает лишние поля", () => {
    const r = createQuoteSchema.safeParse({
      ...base,
      lines: [
        { kind: "door", spec: spec(), qty: 1, price: "225000", hardware: true },
        { kind: "item", name: "Арка", details: ["шпон"], size: null, qty: 2, unit: "set", price: "150000", code: "arch.veneer.1300" },
      ],
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.lines[0]!.price).toBe("225000.00");
    expect(createQuoteSchema.safeParse({ ...base, lines: [], extra: 1 }).success).toBe(false);
    expect(createQuoteSchema.safeParse({ ...base, lines: [{ kind: "door", spec: spec(), qty: 0, price: "1", hardware: true }] }).success).toBe(false);
    expect(createQuoteSchema.safeParse({ ...base, lines: [{ kind: "door", spec: spec(), qty: 1, price: "-5", hardware: true }] }).success).toBe(false);
    expect(createQuoteSchema.safeParse({ ...base, discountPercent: "101", lines: [{ kind: "door", spec: spec(), qty: 1, price: "1", hardware: true }] }).success).toBe(false);
    // цена до 100 млн, итог — до триллиона (numeric(14,2))
    expect(createQuoteSchema.safeParse({ ...base, lines: [{ kind: "door", spec: spec(), qty: 1, price: "100000000", hardware: true }] }).success).toBe(false);
    expect(createQuoteSchema.safeParse({ ...base, lines: Array.from({ length: 60 }, () => ({ kind: "door", spec: spec(), qty: 200, price: "99999999", hardware: true })) }).success).toBe(false);
  });

  it("клиент, объект и вид КП из генератора: пустое — «без», не передано — из сделки", () => {
    const line = { kind: "door", spec: spec(), qty: 1, price: "225000", hardware: true };
    const r = createQuoteSchema.safeParse({ ...base, lines: [line], clientName: "  Алиев А.  ", object: "", cover: false, techSpec: true });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.clientName).toBe("Алиев А.");
      expect(r.data.object).toBeNull();
      expect(r.data.cover).toBe(false);
    }
    const d = createQuoteSchema.safeParse({ ...base, lines: [line] });
    expect(d.success && d.data.clientName === undefined && d.data.object === undefined && d.data.cover === undefined).toBe(true);
    expect(createQuoteSchema.safeParse({ ...base, lines: [line], object: "x".repeat(161) }).success).toBe(false);
  });
});

describe("КП: комплектация галочками (с 04.12)", () => {
  it("ничего не отмечено — строки «Комплектация» нет; отмеченное — в порядке списка", () => {
    const empty = doorLineView(spec({ kit: [] }));
    expect(empty.details).toEqual(["Покрытие: Итальянское виниловое покрытие (Экошпон)", "Особенности: Реверсивная толщина полотна 58 мм"]);
    const v = doorLineView(withKit(spec(), ["transom_one", "dobor", "alu_box_edge"]));
    expect(v.details[1]).toBe("Комплектация: Анодированный алюминиевый короб и кромка / Доборка / Фрамуга односторонняя");
  });
  it("пункты с ценой ставят опцию прайса: наличник с одной стороны −30 000, фрамуга двусторонняя — надбавка", () => {
    const casing = withKit(spec({ options: ["glass"] }), toggleKit([], "casing_one", true));
    expect(casing.options).toEqual(["glass", "casing_one_side"]);
    expect(priceDoor(RULES, casing).price).toBe("220000.00"); // 225 000 + 25 000 − 30 000
    // «или — или»: двухсторонняя обналичка снимает одностороннюю и её скидку
    const back = withKit(casing, toggleKit(casing.kit!, "casing_two", true));
    expect(back.kit).toEqual(["casing_two"]);
    expect(back.options).toEqual(["glass"]);
    let s = withKit(spec(), toggleKit([], "transom_two", true));
    expect(s.options).toEqual(["transom_two_sided"]);
    s = withKit(s, toggleKit(s.kit!, "transom_one", true));
    expect(s.kit).toEqual(["transom_one"]);
    expect(s.options).toEqual([]);
  });
  it("смена покрытия: пункты чужого покрытия снимаются; у эмали алюминиевый короб — с надбавкой", () => {
    const enamel = withKit(spec({ coating: "enamel" }), ["alu_box_edge", "dobor"]);
    expect(enamel.options).toEqual(["alu_box"]);
    const hidden = withKit({ ...enamel, coating: "hidden_primer" }, enamel.kit!);
    expect(hidden.kit).toEqual(["alu_box_edge"]);
    expect(hidden.options).toEqual([]);
  });
  it("старые КП (без отмеченной комплектации) показываются как раньше", () => {
    expect(legacyKit(spec({ options: ["transom_two_sided"] }))).toEqual(["alu_box_edge", "dobor", "casing_two", "transom_two"]);
    expect(doorLineView(spec()).details[1]).toBe("Комплектация: Анодированный алюминиевый короб и кромка / Доборка / Двухсторонняя обналичка / Фрамуга односторонняя");
  });
  it("схема входа принимает комплектацию, неизвестные пункты — нет", () => {
    const base = { dealId: "00000000-0000-4000-8000-000000000001", discountPercent: "0", notes: null, validUntil: null };
    const ok = createQuoteSchema.safeParse({ ...base, lines: [{ kind: "door", spec: spec({ kit: ["dobor", "dobor"] }), qty: 1, price: "1", hardware: true }] });
    expect(ok.success && ok.data.lines[0]!.kind === "door" && ok.data.lines[0]!.spec.kit).toEqual(["dobor"]);
    expect(createQuoteSchema.safeParse({ ...base, lines: [{ kind: "door", spec: { ...spec(), kit: ["gold"] }, qty: 1, price: "1", hardware: true }] }).success).toBe(false);
  });
});
