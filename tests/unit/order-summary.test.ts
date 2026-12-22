import { describe, expect, it } from "vitest";
import { orderDoorsSchema, orderDoorsText, orderLine } from "@/lib/domain/order-summary";
import { moveStageSchema, updateDealSchema } from "@/lib/validation/deals";

const UUID = "00000000-0000-4000-8000-000000000001";

// «Что заказал клиент» на карточке цеха: вписанное менеджером, иначе сводка по бланку замера / пожеланиям.
describe("что заказал клиент", () => {
  it("одно покрытие у всех дверей — без счётчика", () => {
    expect(orderDoorsText({ src: "measurement", doors: 3, coatings: { veneer: 3 } })).toBe("3 двери: шпон");
  });

  it("несколько покрытий — по убыванию, со счётчиком", () => {
    expect(orderDoorsText({ src: "wishes", doors: 6, coatings: { paint: 2, veneer: 4 } })).toBe("6 дверей: шпон ×4, покраска ×2");
  });

  it("без покрытий — только число дверей; неизвестные коды не показываем", () => {
    expect(orderDoorsText({ src: "measurement", doors: 1, coatings: {} })).toBe("1 дверь");
    expect(orderDoorsText({ src: "measurement", doors: 2, coatings: { unknown: 2 } })).toBe("2 двери");
    expect(orderDoorsText({ src: "measurement", doors: 0, coatings: {} })).toBeNull();
  });

  it("вписанное менеджером важнее сводки", () => {
    expect(orderLine("  двери из шпона, 6 шт ", { src: "measurement", doors: 3, coatings: { veneer: 3 } })).toEqual({ text: "двери из шпона, 6 шт", auto: false });
    expect(orderLine(null, { src: "measurement", doors: 3, coatings: { veneer: 3 } })).toEqual({ text: "3 двери: шпон", auto: true });
    expect(orderLine("", null)).toBeNull();
  });

  it("сводка из базы проверяется схемой", () => {
    expect(orderDoorsSchema.safeParse({ src: "measurement", doors: 2, coatings: { veneer: 2 } }).success).toBe(true);
    expect(orderDoorsSchema.safeParse({ src: "other", doors: 2, coatings: {} }).success).toBe(false);
    expect(orderDoorsSchema.safeParse(null).success).toBe(false);
  });
});

// Сумма КП: при переносе в «Коммерческое отправлено» и в карточке — только больше нуля.
describe("сумма коммерческого предложения", () => {
  it("перенос этапа принимает сумму КП строкой без float", () => {
    const r = moveStageSchema.parse({ dealId: UUID, toStageId: UUID, version: 1, offerAmount: "1250000" });
    expect(r.offerAmount).toBe("1250000.00");
  });

  it("ноль и отрицательная сумма — ошибка", () => {
    expect(moveStageSchema.safeParse({ dealId: UUID, toStageId: UUID, version: 1, offerAmount: "0" }).success).toBe(false);
    expect(updateDealSchema.safeParse({ dealId: UUID, version: 1, offerAmount: "-5" }).success).toBe(false);
  });

  it("«что заказал»: пустая строка очищает, длинная — ошибка", () => {
    expect(updateDealSchema.parse({ dealId: UUID, version: 1, orderSummary: "" }).orderSummary).toBeNull();
    expect(updateDealSchema.safeParse({ dealId: UUID, version: 1, orderSummary: "ш".repeat(161) }).success).toBe(false);
  });
});
