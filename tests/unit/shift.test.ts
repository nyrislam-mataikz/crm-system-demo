import { describe, expect, it } from "vitest";
import { shiftState, shortTime, wouldBeLate } from "@/lib/domain/shift";

// 2026-11-13 12:00 по Алматы (UTC+5), пятница
const noon = new Date("2026-11-13T07:00:00Z");
const row = { day: "2026-11-13", startedAt: "2026-11-13T04:02:00Z", late: true, endedAt: null };

describe("смена по кнопке «Начать смену»", () => {
  it("сегодня не начинал — не на смене", () => {
    expect(shiftState(null, noon)).toEqual({ onShift: false, since: null, late: false, ended: false });
  });
  it("начал сегодня — на смене с 9:02, опоздание из базы", () => {
    expect(shiftState(row, noon)).toEqual({ onShift: true, since: "09:02", late: true, ended: false });
  });
  it("закончил — не на смене, но видно, что сегодня был", () => {
    expect(shiftState({ ...row, endedAt: "2026-11-13T06:00:00Z" }, noon)).toEqual({ onShift: false, since: "09:02", late: true, ended: true });
  });
  it("вчерашняя смена в полночь кончилась сама", () => {
    expect(shiftState({ ...row, day: "2026-11-12" }, noon).onShift).toBe(false);
  });
  it("сутки — по Алматы: 12.11 19:30 UTC — это уже 13.11", () => {
    expect(shiftState({ ...row, startedAt: "2026-11-12T19:30:00Z" }, new Date("2026-11-12T20:00:00Z")).since).toBe("00:30");
  });
});

describe("опоздание", () => {
  const days = [1, 2, 3, 4, 5, 6];
  it("9:00 — вовремя, 9:01 — опоздал (рабочий день)", () => {
    expect(wouldBeLate(new Date("2026-11-13T04:00:59Z"), "09:00", days)).toBe(false);
    expect(wouldBeLate(new Date("2026-11-13T04:01:00Z"), "09:00", days)).toBe(true);
  });
  it("в выходной опозданий нет", () => {
    // 2026-11-15 — воскресенье
    expect(wouldBeLate(new Date("2026-11-15T06:00:00Z"), "09:00", days)).toBe(false);
  });
  it("«09:05» → «9:05»", () => {
    expect(shortTime("09:05")).toBe("9:05");
    expect(shortTime("18:00")).toBe("18:00");
  });
});
