import { describe, expect, it } from "vitest";
import { lockMessage, lockMinutes } from "@/lib/domain/lockout";

describe("ступенчатая блокировка входа", () => {
  it("после каждых 5 неудач: 1, 3, 5, 15, 30, дальше +30", () => {
    expect([5, 10, 15, 20, 25, 30, 35, 40].map((n) => lockMinutes(n))).toEqual([1, 3, 5, 15, 30, 60, 90, 120]);
  });
  it("между ступенями — без паузы", () => {
    expect([0, 1, 4, 6, 9, 11, 24].map((n) => lockMinutes(n))).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
  it("шаг для IP — 25", () => {
    expect([24, 25, 50, 51].map((n) => lockMinutes(n, 25))).toEqual([0, 1, 3, 0]);
  });
  it("сообщение — минуты с округлением вверх", () => {
    const now = new Date("2026-10-27T10:00:00Z");
    expect(lockMessage(new Date("2026-10-27T10:02:10Z"), now)).toBe("Слишком много неудачных попыток. Попробуйте через 3 мин.");
    expect(lockMessage(new Date("2026-10-27T10:00:05Z"), now)).toBe("Слишком много неудачных попыток. Попробуйте через 1 мин.");
  });
});
