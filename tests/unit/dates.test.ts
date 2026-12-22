import { describe, expect, it } from "vitest";
import {
  addDays,
  bizToday,
  bizWallTimeToUtc,
  diffDays,
  dueLabel,
  dueState,
  formatDateRu,
  isIsoDate,
  measurementDueOn,
  plural,
  toBizParts,
  tzOffsetMinutes,
} from "@/lib/domain/dates";

describe("часовой пояс", () => {
  it("страж: Asia/Almaty = UTC+05:00 (Казахстан перешёл на +5 с 01.03.2024; старые tzdata дают +6)", () => {
    expect(tzOffsetMinutes(new Date("2026-03-01T00:00:00Z"))).toBe(300);
    expect(tzOffsetMinutes(new Date("2026-07-15T12:00:00Z"))).toBe(300);
  });

  it("до перехода (2023) смещение было +6 — данные tzdata свежие", () => {
    expect(tzOffsetMinutes(new Date("2023-06-01T00:00:00Z"))).toBe(360);
  });
});

describe("bizToday", () => {
  it("в 19:00 UTC по Алматы уже следующий день (00:00)", () => {
    expect(bizToday(new Date("2026-10-23T19:00:00Z"))).toBe("2026-10-24");
  });
  it("в 18:59 UTC по Алматы ещё тот же день (23:59)", () => {
    expect(bizToday(new Date("2026-10-23T18:59:00Z"))).toBe("2026-10-23");
  });
});

describe("время по Алматы ↔ UTC", () => {
  it("11:00 по Алматы = 06:00 UTC", () => {
    expect(bizWallTimeToUtc("2026-10-24", "11:00").toISOString()).toBe("2026-10-24T06:00:00.000Z");
  });
  it("00:30 по Алматы = 19:30 UTC предыдущего дня", () => {
    expect(bizWallTimeToUtc("2026-10-24", "00:30").toISOString()).toBe("2026-10-23T19:30:00.000Z");
  });
  it("обратное преобразование", () => {
    expect(toBizParts(new Date("2026-10-23T19:30:00Z"))).toEqual({ date: "2026-10-24", time: "00:30" });
  });
  it("отклоняет кривые дату и время", () => {
    expect(() => bizWallTimeToUtc("2026-02-30", "10:00")).toThrow();
    expect(() => bizWallTimeToUtc("2026-10-24", "24:00")).toThrow();
  });
});

describe("календарь", () => {
  it("isIsoDate", () => {
    expect(isIsoDate("2026-10-24")).toBe(true);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("24.10.2026")).toBe(false);
  });
  it("addDays через конец месяца и года", () => {
    expect(addDays("2026-10-30", 3)).toBe("2026-11-02");
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2028-02-27", 3)).toBe("2028-03-01");
  });
  it("diffDays", () => {
    expect(diffDays("2026-10-21", "2026-10-24")).toBe(3);
    expect(diffDays("2026-10-24", "2026-10-21")).toBe(-3);
  });
});

describe("срок замера", () => {
  it("оплата в понедельник 21.10 → срок четверг 24.10 включительно", () => {
    expect(measurementDueOn("2026-10-21", 3)).toBe("2026-10-24");
  });
  it("переход месяца", () => {
    expect(measurementDueOn("2026-10-30", 3)).toBe("2026-11-02");
  });
  it("некорректный срок в днях", () => {
    expect(() => measurementDueOn("2026-10-21", 0)).toThrow();
    expect(() => measurementDueOn("2026-10-21", 1.5)).toThrow();
  });
  it("состояние и подпись срока", () => {
    expect(dueState("2026-10-24", "2026-10-22")).toBe("later");
    expect(dueState("2026-10-24", "2026-10-23")).toBe("tomorrow");
    expect(dueState("2026-10-24", "2026-10-24")).toBe("today");
    expect(dueState("2026-10-24", "2026-10-26")).toBe("overdue");
    expect(dueLabel("2026-10-24", "2026-10-22")).toBe("до 24.10 включительно");
    expect(dueLabel("2026-10-24", "2026-10-24")).toBe("сегодня последний день");
    expect(dueLabel("2026-10-24", "2026-10-26")).toBe("просрочено на 2 дня");
    expect(dueLabel("2026-10-24", "2026-10-29")).toBe("просрочено на 5 дней");
  });
});

describe("plural и формат", () => {
  it("склонения", () => {
    expect(plural(1, "день", "дня", "дней")).toBe("день");
    expect(plural(3, "день", "дня", "дней")).toBe("дня");
    expect(plural(11, "день", "дня", "дней")).toBe("дней");
    expect(plural(21, "день", "дня", "дней")).toBe("день");
    expect(plural(112, "день", "дня", "дней")).toBe("дней");
  });
  it("formatDateRu", () => {
    expect(formatDateRu("2026-10-24")).toBe("24.10.2026");
  });
});
