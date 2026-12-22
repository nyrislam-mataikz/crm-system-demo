import { describe, expect, it } from "vitest";
import { FRAME_DEPTH, FRAME_FACE, PLACEHOLDER, leafFinish, sceneDims, swingDeg } from "@/lib/domain/door-scene";
import { emptyDoor, type Door } from "@/lib/domain/measurement-form";

const door = (p: Partial<Door> = {}): Door => ({ ...emptyDoor(), ...p });

describe("3D-эскиз двери: геометрия", () => {
  it("поворот полотна: внутрь — от зрителя, наружу — к зрителю, с учётом стороны петель", () => {
    expect(swingDeg("left", true)).toBe(34);
    expect(swingDeg("left", false)).toBe(-34);
    expect(swingDeg("right", true)).toBe(-34);
    expect(swingDeg("right", false)).toBe(34);
  });

  it("пустая дверь рисуется заглушками и помечает их", () => {
    const s = sceneDims(door());
    expect(s).toMatchObject({ width: PLACEHOLDER.width, height: PLACEHOLDER.height, ceiling: PLACEHOLDER.ceiling, transomH: 0, casingW: 0, swing: 0, hinge: null });
    expect(s.guessed).toEqual({ width: true, height: true, ceiling: true, transom: false, casing: false });
    expect(s.depth).toBe(FRAME_DEPTH);
    expect(s.leafW).toBe(PLACEHOLDER.width - 2 * FRAME_FACE);
  });

  it("фрамуга без высоты — заглушка; потолок поднимается, чтобы дверь поместилась", () => {
    const s = sceneDims(door({ width_mm: 900, height_mm: 2100, transom: "one_sided", ceiling_mm: 2300 }));
    expect(s.transomH).toBe(PLACEHOLDER.transom);
    expect(s.guessed.transom).toBe(true);
    expect(s.ceilingTooLow).toBe(true);
    expect(s.ceiling).toBeGreaterThanOrEqual(2100 + PLACEHOLDER.transom + 200);
  });

  it("потолок достаточно высокий — не трогаем", () => {
    const s = sceneDims(door({ height_mm: 2100, ceiling_mm: 2800, transom: "two_sided", transom_height_mm: 400 }));
    expect(s.ceiling).toBe(2800);
    expect(s.ceilingTooLow).toBe(false);
  });

  it("толщина стены — коробка плюс самый широкий добор", () => {
    const s = sceneDims(door({ extension_left_mm: 280, extension_top_mm: 280, extension_right_mm: 420 }));
    expect(s.depth).toBe(FRAME_DEPTH + 420);
    expect(s.ext).toEqual({ left: 280, top: 280, right: 420 });
  });

  it("две створки делят проём пополам; активная — со стороны петель", () => {
    const s = sceneDims(door({ width_mm: 1500, height_mm: 2100, leaves: 2, opening: "right_out" }));
    expect(s.leafW).toBe((1500 - 2 * FRAME_FACE) / 2);
    expect(s.hinge).toBe("right");
    expect(s.swing).toBe(34);
  });

  it("наличник без ширины — заглушка 80", () => {
    const s = sceneDims(door({ casing: "one_side" }));
    expect(s.casingW).toBe(PLACEHOLDER.casing);
    expect(s.guessed.casing).toBe(true);
  });
});

describe("3D-эскиз двери: покрытие полотна", () => {
  it("покраска берёт цвет из кода RAL, иначе нейтральный", () => {
    expect(leafFinish(door({ coatings: ["primer", "paint"], code: "RAL 9005" }))).toEqual({ kind: "paint", color: "#0e0e10" });
    expect(leafFinish(door({ coatings: ["paint"], code: "RAL 1234" }))).toEqual({ kind: "paint", color: "#cfcac1" });
  });

  it("шпон: по коду цвета — тёмный или светлый", () => {
    expect(leafFinish(door({ coatings: ["veneer"], code: "орех американский" })).kind).toBe("walnut");
    expect(leafFinish(door({ coatings: ["veneer"], code: "дуб натуральный" })).kind).toBe("oak");
  });

  it("зеркало важнее остального; без покрытия — «none»", () => {
    expect(leafFinish(door({ coatings: ["veneer", "mirror"] })).kind).toBe("mirror");
    expect(leafFinish(door({ coatings: ["bamboo"] })).kind).toBe("bamboo");
    expect(leafFinish(door()).kind).toBe("none");
  });
});
