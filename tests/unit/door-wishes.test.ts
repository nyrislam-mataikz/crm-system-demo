import { describe, expect, it } from "vitest";
import { cmToMm, doorsWord, emptyWish, normalizeWishSizes, parseWishDoor, wishExtrasFilled, wishSummary, wishesTotalQty } from "@/lib/domain/door-wishes";
import { emptyDoor } from "@/lib/domain/measurement-form";
import { addDoorWishSchema } from "@/lib/validation/deals";

const DEAL = "11111111-1111-4111-8111-111111111111";

describe("пожелания клиента по дверям", () => {
  it("пустое пожелание — одна дверь без подробностей, проходит проверку", () => {
    const w = emptyWish();
    expect(addDoorWishSchema.safeParse({ dealId: DEAL, ...w }).success).toBe(true);
    expect(wishSummary(w.qty, w.door)).toBe("");
  });

  it("сантиметры по телефону → миллиметры: 80 на 210 → 800×2100", () => {
    expect(cmToMm(80, 200)).toBe(800);
    expect(cmToMm(210, 500)).toBe(2100);
    expect(cmToMm(800, 200)).toBe(800);
    expect(cmToMm(8, 200)).toBe(8); // не похоже ни на см, ни на мм — проверка покажет ошибку
    expect(cmToMm(null, 200)).toBeNull();
    const d = normalizeWishSizes({ ...emptyDoor(), width_mm: 90, height_mm: 240, ceiling_mm: 280 });
    expect([d.width_mm, d.height_mm, d.ceiling_mm]).toEqual([900, 2400, 2800]);
  });

  it("коротко одной строкой", () => {
    const door = { ...emptyDoor(), width_mm: 800, height_mm: 2100, opening: "left_in" as const, coatings: ["veneer" as const], handle: true, mechanism: true };
    expect(wishSummary(3, door)).toBe("3 шт · 800×2100 · левое внутрь · шпон · ручка, механизм");
    expect(wishSummary(1, { ...emptyDoor(), height_mm: 2700 })).toBe("высота 2700");
    expect(wishSummary(1, { ...emptyDoor(), edge: "aluminum", edge_color: "black" })).toBe("кромка алюминиевая (чёрный)");
  });

  it("лишнее и чужое не принимается: количество, размеры, ключи", () => {
    expect(addDoorWishSchema.safeParse({ dealId: DEAL, qty: 0, door: emptyDoor() }).success).toBe(false);
    expect(addDoorWishSchema.safeParse({ dealId: DEAL, qty: 100, door: emptyDoor() }).success).toBe(false);
    expect(addDoorWishSchema.safeParse({ dealId: DEAL, qty: 1, door: { ...emptyDoor(), width_mm: 80 } }).success).toBe(false);
    expect(addDoorWishSchema.safeParse({ dealId: DEAL, qty: 1, door: { ...emptyDoor(), price: 1 } }).success).toBe(false);
  });

  it("зависимые поля чистятся: цвет — только у алюминиевой кромки", () => {
    const r = addDoorWishSchema.parse({ dealId: DEAL, qty: 1, door: { ...emptyDoor(), edge: "veneer", edge_color: "gold" } });
    expect(r.door.edge_color).toBeNull();
  });

  it("из базы — полный объект формы, мусор — пустая дверь", () => {
    expect(parseWishDoor({ width_mm: 700 }).width_mm).toBe(700);
    expect(parseWishDoor({ width_mm: 700 }).coatings).toEqual([]);
    expect(parseWishDoor("мусор")).toEqual(emptyDoor());
  });

  it("итог и раскрытие «Ещё параметры»", () => {
    expect(wishesTotalQty([{ qty: 3 }, { qty: 1 }])).toBe(4);
    expect(doorsWord(1)).toBe("1 дверь");
    expect(doorsWord(3)).toBe("3 двери");
    expect(doorsWord(5)).toBe("5 дверей");
    expect(wishExtrasFilled(emptyDoor())).toEqual([]);
    expect(wishExtrasFilled({ ...emptyDoor(), leaves: 2, handle: true })).toEqual(["створки", "фурнитура"]);
  });
});
