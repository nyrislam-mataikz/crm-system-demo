import { describe, expect, it } from "vitest";
import { clampWindowPos, parseWindowPos } from "@/lib/calls/window-position";

// Окно звонка нельзя утащить за край окна браузера: иначе его не схватить за шапку и не вернуть.

const view = { width: 1280, height: 720 };
const win = { width: 340, height: 420 };

describe("окно звонка: место на экране", () => {
  it("внутри экрана — не меняется", () => {
    expect(clampWindowPos({ right: 24, bottom: 96 }, win, view)).toEqual({ right: 24, bottom: 96 });
  });

  it("утащили за любой край — возвращается с отступом 8", () => {
    expect(clampWindowPos({ right: -500, bottom: -300 }, win, view)).toEqual({ right: 8, bottom: 8 });
    expect(clampWindowPos({ right: 5000, bottom: 5000 }, win, view)).toEqual({ right: 1280 - 340 - 8, bottom: 720 - 420 - 8 });
  });

  it("место от большого монитора на маленьком экране — окно целиком видно", () => {
    const saved = { right: 2400, bottom: 1000 };
    const p = clampWindowPos(saved, win, { width: 1366, height: 640 });
    expect(1366 - p.right - win.width).toBeGreaterThanOrEqual(8); // левый край
    expect(640 - p.bottom - win.height).toBeGreaterThanOrEqual(8); // верхний край — там шапка
  });

  it("окно больше экрана — шапка (верх) и левый край остаются видны", () => {
    const big = { width: 600, height: 900 };
    const small = { width: 500, height: 600 };
    const p = clampWindowPos({ right: 8, bottom: 8 }, big, small);
    expect(small.height - p.bottom - big.height).toBe(8); // верх окна на 8 от верха экрана
    expect(small.width - p.right - big.width).toBe(8);
  });

  it("испорченное место (NaN) — к краю, дробные — округляются", () => {
    expect(clampWindowPos({ right: Number.NaN, bottom: 50.6 }, win, view)).toEqual({ right: 8, bottom: 51 });
  });

  it("сохранённое в браузере: только числа", () => {
    expect(parseWindowPos({ right: 10, bottom: 20 })).toEqual({ right: 10, bottom: 20 });
    expect(parseWindowPos({ right: "10", bottom: 20 })).toBeNull();
    expect(parseWindowPos({ right: Infinity, bottom: 20 })).toBeNull();
    expect(parseWindowPos(null)).toBeNull();
    expect(parseWindowPos([1, 2])).toBeNull();
  });
});
