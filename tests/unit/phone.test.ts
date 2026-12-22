import { describe, expect, it } from "vitest";
import { cleanNational, composePhone, formatPhone, groupNational, normalizePhone, splitPhone, waIdToE164 } from "@/lib/domain/phone";

describe("normalizePhone", () => {
  it("казахстанские форматы дают один номер", () => {
    for (const raw of ["8 701 123 45 67", "87011234567", "+7 (701) 123-45-67", "7011234567", "77011234567"]) {
      expect(normalizePhone(raw)).toBe("+77011234567");
    }
  });
  it("иностранный номер — только с «+»", () => {
    expect(normalizePhone("+49 30 901820")).toBe("+4930901820");
  });
  it("мусор отклоняется", () => {
    expect(normalizePhone("")).toBeNull();
    expect(normalizePhone("abc")).toBeNull();
    expect(normalizePhone("12")).toBeNull();
    expect(normalizePhone("+7 701 123 45 67 ext 5")).toBeNull();
    expect(normalizePhone("8+7011234567")).toBeNull();
  });
});

describe("waIdToE164", () => {
  it("wa_id → E.164", () => {
    expect(waIdToE164("77011234567")).toBe("+77011234567");
  });
  it("не цифры — null", () => {
    expect(waIdToE164("+77011234567")).toBeNull();
    expect(waIdToE164("KZ.abc")).toBeNull();
  });
});

describe("formatPhone", () => {
  it("КЗ номер с пробелами", () => {
    expect(formatPhone("+77011234567")).toBe("+7 701 123 45 67");
  });
  it("пусто", () => {
    expect(formatPhone(null)).toBe("");
  });
});

describe("поле телефона: +[код] [номер]", () => {
  it("номер из базы раскладывается на код и номер", () => {
    expect(splitPhone("+77011234567")).toEqual({ cc: "7", national: "7011234567" });
    expect(splitPhone("+4930901820")).toEqual({ cc: "49", national: "30901820" });
    expect(splitPhone("")).toEqual({ cc: "7", national: "" });
    expect(splitPhone("8 701 123 45 67")).toEqual({ cc: "7", national: "7011234567" });
  });

  it("лишняя 8 или 7 в начале и код страны убираются", () => {
    expect(cleanNational("7", "87011234567")).toBe("7011234567");
    expect(cleanNational("7", "77011234567")).toBe("7011234567");
    expect(cleanNational("7", "+7 (701) 123-45-67")).toBe("7011234567");
    expect(cleanNational("7", "701123")).toBe("701123");
    expect(cleanNational("49", "4930901820")).toBe("30901820");
    expect(cleanNational("7", "1".repeat(20))).toHaveLength(14);
  });

  it("на сервер уходит E.164, пустой номер — пусто", () => {
    expect(composePhone("7", "701 123 45 67")).toBe("+77011234567");
    expect(normalizePhone(composePhone("7", "7011234567"))).toBe("+77011234567");
    expect(composePhone("7", "")).toBe("");
    expect(composePhone("", "7011234567")).toBe("+77011234567");
  });

  it("группы цифр для чтения", () => {
    expect(groupNational("7", "7011234567")).toBe("701 123 45 67");
    expect(groupNational("7", "70112")).toBe("701 12");
    expect(groupNational("49", "30901820")).toBe("309 018 20");
  });
});
