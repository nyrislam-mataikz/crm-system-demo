import { describe, expect, it } from "vitest";
import { parseDealNumber } from "@/lib/domain/deal-number";

describe("parseDealNumber", () => {
  it("номер новой CRM и amoCRM", () => {
    expect(parseDealNumber("№ 1043")).toBe(1043);
    expect(parseDealNumber("№1043")).toBe(1043);
    expect(parseDealNumber("#28734211")).toBe(28734211);
    expect(parseDealNumber("1043")).toBe(1043);
  });
  it("телефон не путаем с номером сделки", () => {
    expect(parseDealNumber("87011234567")).toBeNull();
    expect(parseDealNumber("77011234567")).toBeNull();
    expect(parseDealNumber("+77011234567")).toBeNull();
  });
  it("мусор", () => {
    expect(parseDealNumber("abc")).toBeNull();
    expect(parseDealNumber("0")).toBeNull();
    expect(parseDealNumber("")).toBeNull();
  });
});
