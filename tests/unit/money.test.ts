import { describe, expect, it } from "vitest";
import { formatMoney, fromTiyn, groupThousands, normalizeMoney, parseMoneyInput, percentOf, toTiyn } from "@/lib/domain/money";

describe("тиыны", () => {
  it("туда и обратно без потерь", () => {
    expect(fromTiyn(toTiyn("1250000.5"))).toBe("1250000.50");
    expect(fromTiyn(toTiyn("0.01"))).toBe("0.01");
    expect(fromTiyn(toTiyn("-15"))).toBe("-15.00");
  });
  it("нет дрейфа float: 0.1 + 0.2", () => {
    expect(fromTiyn(toTiyn("0.1") + toTiyn("0.2"))).toBe("0.30");
  });
  it("отклоняет лишние знаки и мусор", () => {
    expect(normalizeMoney("1.005")).toBeNull();
    expect(normalizeMoney("1e5")).toBeNull();
    expect(normalizeMoney("1234567890123")).toBeNull(); // больше 12 цифр
    expect(normalizeMoney(" 100 ")).toBe("100.00");
  });
});

describe("percentOf (предоплата)", () => {
  it("70% от 1 000 000", () => {
    expect(percentOf("1000000", 70)).toBe("700000.00");
  });
  it("округление половины вверх", () => {
    expect(percentOf("0.05", 50)).toBe("0.03");
    expect(percentOf("333333.33", 70)).toBe("233333.33");
    expect(percentOf("100.01", 50)).toBe("50.01");
  });
  it("дробный процент", () => {
    expect(percentOf("1000", "33.33")).toBe("333.30");
  });
  it("процент вне диапазона", () => {
    expect(() => percentOf("1000", 101)).toThrow();
  });
});

describe("formatMoney", () => {
  it("тысячи через неразрывный пробел и знак тенге", () => {
    expect(formatMoney("1250000.00")).toBe("1 250 000 ₸");
    expect(formatMoney("1250000.50")).toBe("1 250 000,50 ₸");
    expect(formatMoney("-500")).toBe("−500 ₸");
    expect(formatMoney(null)).toBe("");
  });
});

describe("поле ввода суммы", () => {
  it("groupThousands / parseMoneyInput", () => {
    expect(groupThousands("1250000")).toBe("1 250 000");
    expect(parseMoneyInput("1 250 000,5")).toBe("1250000.5");
    expect(parseMoneyInput("12a3")).toBe("123");
  });
});
