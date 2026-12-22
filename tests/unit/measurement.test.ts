import { describe, expect, it } from "vitest";
import { measurementBadge } from "@/lib/domain/measurement";

describe("measurementBadge", () => {
  const today = "2026-10-22";
  const now = new Date("2026-10-22T05:00:00Z"); // 10:00 по Алматы

  it("ожидает назначения, срок впереди", () => {
    expect(measurementBadge({ status: "pending", dueOn: "2026-10-24", start: null }, today, now)).toEqual({ tone: "warning", label: "Замер до 24.10" });
  });
  it("сегодня последний день", () => {
    expect(measurementBadge({ status: "pending", dueOn: "2026-10-22", start: null }, today, now)?.label).toBe("Замер: сегодня последний день");
  });
  it("просрочен", () => {
    expect(measurementBadge({ status: "pending", dueOn: "2026-10-20", start: null }, today, now)).toEqual({ tone: "danger", label: "Замер просрочен на 2 дня" });
  });
  it("назначен — время по Алматы", () => {
    expect(measurementBadge({ status: "scheduled", dueOn: "2026-10-24", start: "2026-10-23T06:00:00Z" }, today, now)).toEqual({
      tone: "accent",
      label: "Замер 23.10 11:00",
    });
  });
  it("назначен позже срока — красный", () => {
    expect(measurementBadge({ status: "scheduled", dueOn: "2026-10-24", start: "2026-10-25T06:00:00Z" }, today, now)?.tone).toBe("danger");
  });
  it("визит прошёл, не отмечен", () => {
    const later = new Date("2026-10-23T12:00:00Z"); // визит 06:00Z + 1ч + 3ч < 12:00Z
    expect(measurementBadge({ status: "scheduled", dueOn: "2026-10-24", start: "2026-10-23T06:00:00Z" }, "2026-10-23", later)?.label).toBe("Замер не отмечен");
  });
  it("выполнен / отменён / нет замера", () => {
    expect(measurementBadge({ status: "done", dueOn: null, start: null }, today, now)?.tone).toBe("success");
    expect(measurementBadge({ status: "cancelled", dueOn: null, start: null }, today, now)).toBeNull();
    expect(measurementBadge(null, today, now)).toBeNull();
  });
});
