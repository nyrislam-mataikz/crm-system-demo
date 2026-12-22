import { describe, expect, it } from "vitest";
import { addMonths, taskDuePresets } from "@/lib/domain/dates";
import { paymentState } from "@/lib/domain/payment-state";
import { effectiveTaskFilter, parseColumnFilters, parseTaskFilter, serializeColumnFilters, taskFilterConditions } from "@/lib/domain/task-filter";

const STAGE_A = "11111111-1111-4111-8111-111111111111";
const STAGE_B = "22222222-2222-4222-8222-222222222222";

describe("фильтр сделок по задачам", () => {
  const now = new Date("2026-11-05T05:00:00Z"); // 10:00 по Алматы, четверг

  it("разбирает только известные варианты", () => {
    expect(parseTaskFilter("today")).toBe("today");
    expect(parseTaskFilter("all")).toBeUndefined();
    expect(parseTaskFilter("today'; drop")).toBeUndefined();
  });

  it("просроченные — срок ближайшей задачи раньше «сейчас»", () => {
    expect(taskFilterConditions("overdue", now)).toEqual([["next_task_at", "lt", "2026-11-05T05:00:00.000Z"]]);
  });

  it("сегодня — от «сейчас» до полуночи по Алматы", () => {
    expect(taskFilterConditions("today", now)).toEqual([
      ["next_task_at", "gte", "2026-11-05T05:00:00.000Z"],
      ["next_task_at", "lt", "2026-11-05T19:00:00.000Z"],
    ]);
  });

  it("завтра — сутки по Алматы", () => {
    expect(taskFilterConditions("tomorrow", now)).toEqual([
      ["next_task_at", "gte", "2026-11-05T19:00:00.000Z"],
      ["next_task_at", "lt", "2026-11-06T19:00:00.000Z"],
    ]);
  });

  it("неделя и месяц — 7 и 30 дней вперёд, включая сегодня", () => {
    expect(taskFilterConditions("week", now)[1]).toEqual(["next_task_at", "lt", "2026-11-11T19:00:00.000Z"]);
    expect(taskFilterConditions("month", now)[1]).toEqual(["next_task_at", "lt", "2026-12-04T19:00:00.000Z"]);
  });

  it("без задач — нет ближайшего срока", () => {
    expect(taskFilterConditions("none", now)).toEqual([["next_task_at", "is", "null"]]);
  });

  it("фильтры колонок: мусор отбрасывается, порядок в адресе постоянный", () => {
    const parsed = parseColumnFilters([`${STAGE_B}.none`, `${STAGE_A}.today`, `${STAGE_A}x.today`, "bad", `${STAGE_A}.drop`, `${STAGE_B}.all`]);
    expect(parsed).toEqual({ [STAGE_A]: "today", [STAGE_B]: "all" });
    expect(serializeColumnFilters(parsed)).toEqual([`${STAGE_A}.today`, `${STAGE_B}.all`]);
  });

  it("фильтр колонки важнее общего, «all» снимает общий", () => {
    expect(effectiveTaskFilter("overdue", undefined)).toBe("overdue");
    expect(effectiveTaskFilter("overdue", "today")).toBe("today");
    expect(effectiveTaskFilter("overdue", "all")).toBeUndefined();
    expect(effectiveTaskFilter(undefined, undefined)).toBeUndefined();
  });
});

describe("быстрый выбор срока задачи", () => {
  it("через месяц — тот же день, а 31-е — в последний день короткого месяца", () => {
    expect(addMonths("2026-11-05", 1)).toBe("2026-12-05");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
  });
  it("сегодня — на ближайший целый час по Алматы, поздно вечером — 23:59", () => {
    const p = taskDuePresets(new Date("2026-11-05T05:20:00Z")); // 10:20 по Алматы
    expect(p.map((x) => [x.key, x.date])).toEqual([
      ["today", "2026-11-05"],
      ["tomorrow", "2026-11-06"],
      ["week", "2026-11-12"],
      ["month", "2026-12-05"],
    ]);
    expect(p[0]!.time).toBe("11:00");
    expect(taskDuePresets(new Date("2026-11-05T18:30:00Z"))[0]!.time).toBe("23:59"); // 23:30 по Алматы
  });
});

describe("метка оплаты", () => {
  it("нет оплат — метки нет", () => {
    expect(paymentState("100000.00", "0.00", "70000.00")).toEqual({ state: "none" });
  });
  it("внесено меньше предоплаты — частичная", () => {
    expect(paymentState("100000.00", "20000.00", "70000.00")).toEqual({ state: "partial", share: 20 });
  });
  it("предоплата набрана — зелёная", () => {
    expect(paymentState("100000.00", "70000.00", "70000.00")).toEqual({ state: "prepaid", share: 70 });
  });
  it("99,99% — ещё не 100%", () => {
    expect(paymentState("100000.00", "99999.99", "70000.00")).toEqual({ state: "prepaid", share: 99 });
  });
  it("оплачено полностью (и переплата) — 100%", () => {
    expect(paymentState("100000.00", "100000.00", "70000.00")).toEqual({ state: "full", share: 100 });
    expect(paymentState("100000.00", "120000.00", "70000.00")).toEqual({ state: "full", share: 100 });
  });
  it("сумма сделки не указана — «Есть оплата» без процента", () => {
    expect(paymentState(null, "5000.00", null)).toEqual({ state: "prepaid", share: null });
  });
});
