import { describe, expect, it } from "vitest";
import { taskSignal } from "@/lib/domain/task-signal";

describe("taskSignal", () => {
  const now = new Date("2026-11-03T05:00:00Z"); // 10:00 по Алматы

  it("нет открытых задач — оранжевая точка", () => {
    expect(taskSignal(null, 0, now)).toMatchObject({ kind: "none", label: "Нет задач" });
    expect(taskSignal("2026-11-03T08:00:00Z", 0, now).label).toBe("Нет задач");
  });
  it("просрочена — красная, со сроком в подсказке", () => {
    const s = taskSignal("2026-11-02T09:30:00Z", 1, now);
    expect(s).toMatchObject({ kind: "overdue", label: "Просрочено" });
    expect(s.title).toMatch(/^Задача просрочена/);
    expect(s.title).toContain("02.11 в 14:30");
  });
  it("сегодня, но час уже прошёл — просрочена", () => {
    expect(taskSignal("2026-11-03T04:59:00Z", 1, now).kind).toBe("overdue");
  });
  it("сегодня — зелёная, время по Алматы", () => {
    expect(taskSignal("2026-11-03T10:00:00Z", 1, now)).toMatchObject({ kind: "today", label: "Задача сегодня 15:00" });
  });
  it("сегодня по Алматы, хотя в UTC ещё вчера", () => {
    const lateNight = new Date("2026-11-02T19:30:00Z"); // 00:30 по Алматы 03.11
    expect(taskSignal("2026-11-02T20:00:00Z", 1, lateNight).label).toBe("Задача сегодня 01:00");
  });
  it("завтра — своя метка со временем", () => {
    expect(taskSignal("2026-11-04T04:00:00Z", 1, now)).toMatchObject({ kind: "tomorrow", label: "Задача завтра 09:00" });
  });
  it("позже завтра — кружок, дата и время в подсказке", () => {
    const s = taskSignal("2026-11-10T04:00:00Z", 1, now);
    expect(s).toMatchObject({ kind: "later", label: "Задача 10.11" });
    expect(s.title).toContain("10.11 в 09:00");
  });
  it("послезавтра по Алматы — уже «позже»", () => {
    expect(taskSignal("2026-11-04T19:00:00Z", 1, now).kind).toBe("later"); // 00:00 05.11 по Алматы
  });
  it("несколько задач — «+N» к ближайшей", () => {
    expect(taskSignal("2026-11-03T10:00:00Z", 3, now).label).toBe("Задача сегодня 15:00 +2");
    expect(taskSignal("2026-11-03T10:00:00Z", 3, now).title).toContain("Открытых задач: 3");
  });
});
