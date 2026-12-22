import { describe, expect, it } from "vitest";
import { ERP_SECTION_REWRITES, erpRoute } from "@/lib/domain/erp-routing";
import { SECTION_HEADER } from "@/lib/domain/wa-routing";
import nextConfig from "@/next.config";
import { metricValue } from "@/components/erp/format";
import { advanceDeduction, breakdownHref, isMonthKey, monthEnd, monthPeriodQuery, monthProgress, nextTier, partState, planTitle, reachedTier, resolveMonth, shiftMonth, tierBonus, type Tier } from "@/lib/domain/erp";
import { resolvePeriod } from "@/lib/domain/periods";

describe("ERP: подмена адреса — правилом next.config по заголовку раздела", () => {
  it("правило есть в next.config и даёт тот же адрес, что erpRoute", async () => {
    const rewrites = await nextConfig.rewrites!();
    const before = Array.isArray(rewrites) ? rewrites : rewrites.beforeFiles;
    const [rule] = ERP_SECTION_REWRITES;
    expect(before).toContainEqual({ source: rule.source, has: [{ type: "header", key: SECTION_HEADER, value: "erp" }], destination: rule.destination });
    // «/:path*» → «/erp/:path*»: пустой путь даёт /erp, остальные — /erp + путь
    for (const p of ["/", "/kpi", "/payroll/2026-11"]) {
      const expected = p === "/" ? "/erp" : `/erp${p}`;
      expect(erpRoute("erp.demo-crm.example", p, "erp.demo-crm.example", "https://erp.demo-crm.example")).toEqual({ kind: "rewrite", to: expected });
    }
  });
});

describe("ERP: адрес erp.demo-crm.example", () => {
  const erp = "erp.demo-crm.example";
  const origin = "https://erp.demo-crm.example";

  it("на хосте ERP короткие адреса ведут в раздел /erp", () => {
    expect(erpRoute(erp, "/", erp, origin)).toEqual({ kind: "rewrite", to: "/erp" });
    expect(erpRoute(erp, "/kpi", erp, origin)).toEqual({ kind: "rewrite", to: "/erp/kpi" });
    expect(erpRoute("ERP.demo-crm.example", "/payroll", erp, origin)).toEqual({ kind: "rewrite", to: "/erp/payroll" });
  });

  it("вход, профиль и API на хосте ERP — общие с CRM", () => {
    for (const p of ["/login", "/login/mfa", "/api/me/unread", "/privacy"]) {
      expect(erpRoute(erp, p, erp, origin)).toEqual({ kind: "pass" });
    }
  });

  it("профиль и уведомления на хосте ERP ведут на адрес CRM (их меню — меню CRM)", () => {
    expect(erpRoute(erp, "/profile/password", erp, origin, "https://demo-crm.example")).toEqual({ kind: "redirect", to: "https://demo-crm.example/profile/password" });
    expect(erpRoute(erp, "/notifications", erp, origin, "https://demo-crm.example")).toEqual({ kind: "redirect", to: "https://demo-crm.example/notifications" });
    expect(erpRoute(erp, "/kpi", erp, origin, "https://demo-crm.example")).toEqual({ kind: "rewrite", to: "/erp/kpi" });
  });

  it("двойной префикс на хосте ERP — 404", () => {
    expect(erpRoute(erp, "/erp/kpi", erp, origin)).toEqual({ kind: "not_found" });
  });

  it("/erp/* на адресе CRM уходит на адрес ERP", () => {
    expect(erpRoute("demo-crm.example", "/erp", erp, origin)).toEqual({ kind: "redirect", to: "https://erp.demo-crm.example/" });
    expect(erpRoute("demo-crm.example", "/erp/kpi", erp, origin)).toEqual({ kind: "redirect", to: "https://erp.demo-crm.example/kpi" });
  });

  it("без ERP_ORIGIN раздел /erp закрыт, остальное не трогается", () => {
    expect(erpRoute("demo-crm.example", "/erp/kpi", null, null)).toEqual({ kind: "not_found" });
    expect(erpRoute("demo-crm.example", "/deals", null, null)).toEqual({ kind: "pass" });
    expect(erpRoute(null, "/deals", erp, origin)).toEqual({ kind: "pass" });
  });

  it("CRM-страницы на адресе CRM не трогаются", () => {
    expect(erpRoute("demo-crm.example", "/deals/1001", erp, origin)).toEqual({ kind: "pass" });
    expect(erpRoute("demo-crm.example", "/erpx", erp, origin)).toEqual({ kind: "pass" });
  });
});

describe("ERP: ступени бонуса", () => {
  const tiers: Tier[] = [
    { threshold_percent: 80, reward_kind: "fixed", reward_value: 20000 },
    { threshold_percent: 100, reward_kind: "fixed", reward_value: 50000 },
    { threshold_percent: 120, reward_kind: "percent", reward_value: 3 },
  ];

  it("бонус — за самую высокую достигнутую ступень", () => {
    expect(reachedTier(tiers, 50)).toBeNull();
    expect(reachedTier(tiers, 80)?.reward_value).toBe(20000);
    expect(reachedTier(tiers, 119.9)?.reward_value).toBe(50000);
    expect(reachedTier(tiers, 150)?.reward_kind).toBe("percent");
  });

  it("процентная награда — от суммы успешных сделок, с округлением до тиына", () => {
    expect(tierBonus(reachedTier(tiers, 130), 1_234_567.89)).toBe(37037.04);
    expect(tierBonus(reachedTier(tiers, 100), 1_000_000)).toBe(50000);
    expect(tierBonus(null, 1_000_000)).toBe(0);
    expect(tierBonus({ threshold_percent: 100, reward_kind: "percent", reward_value: 5 }, -100)).toBe(0);
  });

  it("следующая ступень — ближайшая недостигнутая", () => {
    expect(nextTier(tiers, 0)?.threshold_percent).toBe(80);
    expect(nextTier(tiers, 100)?.threshold_percent).toBe(120);
    expect(nextTier(tiers, 200)).toBeNull();
  });
});

describe("ERP: авансы и месяцы", () => {
  it("аванс удерживается только из оклада, остаток переходит дальше", () => {
    expect(advanceDeduction(30000, 250000)).toEqual({ deducted: 30000, carry: 0 });
    expect(advanceDeduction(300000, 250000)).toEqual({ deducted: 250000, carry: 50000 });
    expect(advanceDeduction(0, 250000)).toEqual({ deducted: 0, carry: 0 });
    expect(advanceDeduction(-5000, 250000)).toEqual({ deducted: 0, carry: -5000 });
  });

  it("месяц из адреса: непонятное или слишком далёкое — текущий", () => {
    const now = new Date("2026-11-16T06:00:00Z");
    expect(resolveMonth("2026-10", now)).toBe("2026-10");
    expect(resolveMonth("2026-13", now)).toBe("2026-11");
    expect(resolveMonth("abc", now)).toBe("2026-11");
    expect(resolveMonth("2028-01", now)).toBe("2026-11");
    expect(isMonthKey("2026-00")).toBe(false);
  });

  it("сдвиг месяца и последний день", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(monthEnd("2026-02")).toBe("2026-02-28");
    expect(monthEnd("2028-02")).toBe("2028-02-29");
  });

  it("темп месяца: сколько дней прошло", () => {
    const now = new Date("2026-11-16T06:00:00Z");
    expect(monthProgress("2026-11", now)).toEqual({ passed: 16, total: 30 });
    expect(monthProgress("2026-10", now)).toEqual({ passed: 31, total: 31 });
    expect(monthProgress("2026-12", now)).toEqual({ passed: 0, total: 31 });
  });
});

describe("ERP: цех", () => {
  it("состояние детали по остатку ресурса", () => {
    expect(partState(0, 15)).toMatchObject({ state: "ok", remaining: 15, percent: 0 });
    expect(partState(12, 15)).toMatchObject({ state: "soon", remaining: 3 });
    expect(partState(15, 15)).toMatchObject({ state: "due", remaining: 0, percent: 100 });
    expect(partState(20, 15)).toMatchObject({ state: "due", remaining: -5, percent: 100 });
  });

  it("название плана", () => {
    expect(planTitle("doors_sold", "veneer", null)).toBe("Проданные двери · Шпон");
    expect(planTitle("revenue_won", null, null)).toBe("Сумма успешных сделок, ₸");
    expect(planTitle("revenue_won", null, "Рывок")).toBe("Рывок");
  });
});

describe("ERP: значения показателей", () => {
  it("ноль штук — «0», а не «-0»; дробное — вверх", () => {
    expect(metricValue("leads_received", 0)).toBe("0");
    expect(metricValue("doors_sold", 2.2)).toBe("3");
  });
});

describe("ERP: расшифровка цифр — период месяца и адрес", () => {
  const now = new Date("2026-12-07T06:00:00Z"); // 07.12.2026 по Алматы
  it("текущий месяц — «Месяц» (с 1-го по сегодня), прошедший — весь месяц, будущий — нет", () => {
    expect(monthPeriodQuery("2026-12", now)).toBe("p=month");
    expect(monthPeriodQuery("2026-11", now)).toBe("p=custom&from=2026-11-01&to=2026-11-30");
    expect(monthPeriodQuery("2027-01", now)).toBeNull();
    expect(monthPeriodQuery("2026-13", now)).toBeNull();
  });
  it("период прошедшего месяца принимается страницей как есть (а не сбрасывается на неделю)", () => {
    const q = new URLSearchParams(monthPeriodQuery("2026-02", now) ?? "");
    const p = resolvePeriod({ p: q.get("p"), from: q.get("from"), to: q.get("to") }, now);
    expect([p.key, p.fromDate, p.toDate]).toEqual(["custom", "2026-02-01", "2026-02-28"]);
  });
  it("адрес: сотрудник, период, раздел", () => {
    expect(breakdownHref("00000000-0000-0000-0000-0000000000e8", "p=month", "cash")).toBe("/breakdown?emp=00000000-0000-0000-0000-0000000000e8&p=month#cash");
    expect(breakdownHref(null, "p=week")).toBe("/breakdown?p=week");
    expect(breakdownHref(null, "")).toBe("/breakdown");
  });
});
