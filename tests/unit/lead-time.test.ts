import { describe, expect, it } from "vitest";
import { leadAge, leadAtTitle } from "@/lib/domain/lead-time";

// 18.11.2026 15:00 по Алматы (UTC+5)
const now = new Date("2026-11-18T10:00:00Z");

describe("когда поступила заявка", () => {
  it("сегодня — сколько назад", () => {
    expect(leadAge("2026-11-18T09:59:30Z", now)).toBe("только что");
    expect(leadAge("2026-11-18T09:54:00Z", now)).toBe("6 минут назад");
    expect(leadAge("2026-11-18T09:59:00Z", now)).toBe("1 минуту назад");
    expect(leadAge("2026-11-18T09:58:00Z", now)).toBe("2 минуты назад");
    expect(leadAge("2026-11-18T09:00:00Z", now)).toBe("1 час назад");
    expect(leadAge("2026-11-18T05:30:00Z", now)).toBe("4 часа назад");
    // 00:10 по Алматы — ещё сегодня
    expect(leadAge("2026-11-17T19:10:00Z", now)).toBe("14 часов назад");
  });
  it("вчера и раньше — дата и время", () => {
    expect(leadAge("2026-11-17T09:30:00Z", now)).toBe("вчера, 14:30");
    expect(leadAge("2026-11-12T03:05:00Z", now)).toBe("12.11, 08:05");
    expect(leadAge("2025-12-31T10:00:00Z", now)).toBe("31.12.2025");
  });
  it("часы устройства спешат — не «в будущем»", () => {
    expect(leadAge("2026-11-18T10:00:30Z", now)).toBe("только что");
  });
  it("подсказка — полная дата по Алматы", () => {
    expect(leadAtTitle("2026-11-17T19:10:00Z")).toBe("Заявка поступила 18.11.2026 в 00:10");
  });
});
