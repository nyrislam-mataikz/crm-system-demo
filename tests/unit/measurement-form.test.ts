import { describe, expect, it } from "vitest";
import {
  casingLabel,
  copyDoor,
  doorMissing,
  doorSchema,
  doorSummary,
  doorsSchema,
  emptyDoor,
  extensionLabel,
  hingesLabel,
  normalizeDoor,
  parseDoors,
  transomLabel,
  type Door,
} from "@/lib/domain/measurement-form";

const door = { ...emptyDoor(), room: "Спальня", width_mm: 800, height_mm: 2100, opening: "left_in" as const };

describe("бланк замера: дверь", () => {
  it("принимает полную дверь", () => {
    const full = doorSchema.parse({
      ...door,
      leaves: 2,
      transom: "one_sided",
      transom_height_mm: 1000,
      extension_left_mm: 280,
      extension_top_mm: 280,
      extension_right_mm: 300,
      casing: "both_sides",
      casing_width_mm: 100,
      hinges: 3,
      edge: "aluminum",
      edge_color: "black",
      coatings: ["primer"],
    });
    expect(full).toMatchObject({ width_mm: 800, leaves: 2, transom_height_mm: 1000, extension_right_mm: 300, casing_width_mm: 100, hinges: 3 });
  });

  it("лишнее поле — ошибка (то же правило в базе); старый ключ добора — тоже лишний", () => {
    expect(doorSchema.safeParse({ ...door, price: 1 }).success).toBe(false);
    expect(doorSchema.safeParse({ ...door, extension_mm: 120 }).success).toBe(false);
  });

  it("размеры — целые миллиметры в разумных пределах", () => {
    const narrow = doorSchema.safeParse({ ...door, width_mm: 100 });
    expect(narrow.success).toBe(false);
    expect(narrow.error?.issues[0]?.message).toBe("Ширина: не меньше 200 мм");
    expect(doorSchema.safeParse({ ...door, height_mm: 2100.5 }).success).toBe(false);
    expect(doorSchema.safeParse({ ...door, ceiling_mm: 12000 }).success).toBe(false);
    expect(doorSchema.safeParse({ ...door, transom_height_mm: 20 }).success).toBe(false);
    expect(doorSchema.safeParse({ ...door, casing_width_mm: 400 }).success).toBe(false);
    expect(doorSchema.safeParse({ ...door, leaves: 3 }).success).toBe(false);
  });

  it("пустой текст → null, покрытия без повторов", () => {
    expect(doorSchema.parse({ ...door, room: "  ", coatings: ["paint", "paint"] })).toMatchObject({ room: null, coatings: ["paint"] });
  });

  it("зависимые поля: цвет — у алюминиевой кромки, высота — у фрамуги, ширина — у наличника", () => {
    const [veneer, alu, bare] = doorsSchema.parse([
      { ...door, edge: "veneer", edge_color: "gold" },
      { ...door, edge: "aluminum", edge_color: "gold" },
      { ...door, transom: "none", transom_height_mm: 400, casing: "none", casing_width_mm: 100 },
    ]);
    expect(veneer?.edge_color).toBeNull();
    expect(alu?.edge_color).toBe("gold");
    expect(bare).toMatchObject({ transom_height_mm: null, casing_width_mm: null });
  });

  it("не больше 200 дверей", () => {
    expect(doorsSchema.safeParse(Array.from({ length: 201 }, () => emptyDoor())).success).toBe(false);
  });
});

describe("бланк замера: помощники", () => {
  it("копия двери — целиком: размеры, комната, примечание и прикреплённые фото (18.11)", () => {
    const src: Door = {
      ...door,
      room: "Спальня",
      ceiling_mm: 2800,
      wall_width_mm: 120,
      hinges: 5,
      handle: true,
      coatings: ["mirror"],
      notes: "скол",
      extension_left_mm: 280,
      extension_height_mm: 2150,
      transom: "one_sided",
      transom_height_mm: 500,
      transom_width_mm: 900,
      casing: "both_sides",
      casing_width_mm: 100,
      casing_height_mm: 2300,
      edge: "enamel",
      files: ["11111111-1111-4111-8111-111111111111"],
    };
    const c = copyDoor(src);
    expect(c).toEqual(src);
    // копия — отдельный объект: правка копии не меняет оригинал
    c.files.push("22222222-2222-4222-8222-222222222222");
    c.coatings.push("pvc");
    expect(src.files).toHaveLength(1);
    expect(src.coatings).toEqual(["mirror"]);
  });

  it("новые поля бланка: петли любым числом, кромка «Эмаль», зависимые размеры (18.11)", () => {
    const ok = doorSchema.safeParse({ ...door, hinges: 6, edge: "enamel", wall_width_mm: 120 });
    expect(ok.success).toBe(true);
    expect(doorSchema.safeParse({ ...door, hinges: 21 }).success).toBe(false);
    expect(doorSchema.safeParse({ ...door, hinges: 0 }).success).toBe(false);
    expect(doorSchema.safeParse({ ...door, files: ["не-id"] }).success).toBe(false);
    // размеры фрамуги, наличника и добора без них самих — убираются
    const n = normalizeDoor({ ...door, transom: "none", transom_width_mm: 900, casing: "none", casing_height_mm: 2300, extension_height_mm: 2100 });
    expect(n).toMatchObject({ transom_width_mm: null, casing_height_mm: null, extension_height_mm: null });
    expect(hingesLabel(1)).toBe("1 петля");
    expect(hingesLabel(3)).toBe("3 петли");
    expect(hingesLabel(5)).toBe("5 петель");
    expect(hingesLabel(12)).toBe("12 петель");
  });

  it("чего не хватает для «Замер выполнен»", () => {
    expect(doorMissing(emptyDoor())).toEqual(["ширина", "высота", "открывание"]);
    expect(doorMissing(door)).toEqual([]);
  });

  it("двери из базы: пропущенные поля — по умолчанию, мусор — пустая дверь", () => {
    const [a, b] = parseDoors([{ width_mm: 700, opening: "right_out" }, { opening: "up" }]);
    expect(a).toEqual({ ...emptyDoor(), width_mm: 700, opening: "right_out" });
    expect(b).toEqual(emptyDoor());
    expect(parseDoors(null)).toEqual([]);
  });

  it("старый черновик с одним добором раскладывается по сторонам", () => {
    const [a] = parseDoors([{ width_mm: 700, extension_mm: 120 }]);
    expect(a).toMatchObject({ extension_left_mm: 120, extension_top_mm: 120, extension_right_mm: 120 });
    expect(a).not.toHaveProperty("extension_mm");
  });

  it("добор одной строкой", () => {
    expect(extensionLabel(door)).toBeNull();
    expect(extensionLabel({ ...door, extension_left_mm: 280, extension_top_mm: 280, extension_right_mm: 280 })).toBe("280");
    expect(extensionLabel({ ...door, extension_left_mm: 280, extension_right_mm: 300 })).toBe("Л 280 · В — · П 300");
  });

  it("фрамуга и наличник словами", () => {
    expect(transomLabel(door)).toBe("Нет");
    expect(transomLabel({ ...door, transom: "one_sided" })).toBe("Односторонняя, размер не указан");
    expect(transomLabel({ ...door, transom: "two_sided", transom_height_mm: 1000 })).toBe("Двухсторонняя, высота 1000 мм");
    expect(transomLabel({ ...door, transom: "two_sided", transom_height_mm: 400, transom_width_mm: 900 })).toBe("Двухсторонняя, высота 400 × ширина 900 мм");
    expect(casingLabel(door)).toBe("Нет");
    expect(casingLabel({ ...door, casing: "one_side", casing_width_mm: 100 })).toBe("С одной стороны, ширина 100 мм");
    expect(casingLabel({ ...door, casing: "one_side", casing_width_mm: 100, casing_height_mm: 2250 })).toBe("С одной стороны, высота 2250 × ширина 100 мм");
  });

  it("краткая строка двери", () => {
    expect(doorSummary({ ...door, hinges: 3, coatings: ["primer", "paint"] })).toBe("800×2100 · левое внутрь · 3 петли · грунт под покраску, покраска");
    expect(
      doorSummary({ ...door, leaves: 2, transom: "one_sided", transom_height_mm: 1000, extension_left_mm: 280, extension_top_mm: 280, extension_right_mm: 280, casing: "one_side", casing_width_mm: 100 }),
    ).toBe("800×2100 · 2 створки · левое внутрь · фрамуга 1000 · добор 280 · наличник 100");
  });
});
