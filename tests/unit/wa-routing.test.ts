import { describe, expect, it } from "vitest";
import { SECTION_HEADER, SECTION_REWRITES, waRoute } from "@/lib/domain/wa-routing";
import nextConfig from "@/next.config";

const WA = "wa.demo-crm.example";
const WA_ORIGIN = "https://wa.demo-crm.example";
const CRM = "https://demo-crm.example";

describe("адрес WhatsApp для менеджеров", () => {
  it("на хосте WhatsApp «/» — раздел переписки", () => {
    expect(waRoute(WA, "/", WA, WA_ORIGIN, CRM)).toEqual({ kind: "rewrite", to: "/wa" });
    expect(waRoute("WA.demo-crm.example", "/", WA, WA_ORIGIN, CRM)).toEqual({ kind: "rewrite", to: "/wa" });
  });
  it("вход, API и статика — как есть", () => {
    for (const p of ["/login", "/login/mfa", "/api/chats/threads", "/_next/static/x.js", "/privacy"]) expect(waRoute(WA, p, WA, WA_ORIGIN, CRM)).toEqual({ kind: "pass" });
  });
  it("страницы CRM на хосте WhatsApp — на адрес CRM", () => {
    expect(waRoute(WA, "/deals/1035", WA, WA_ORIGIN, CRM)).toEqual({ kind: "redirect", to: "https://demo-crm.example/deals/1035" });
    expect(waRoute(WA, "/profile/password", WA, WA_ORIGIN, CRM)).toEqual({ kind: "redirect", to: "https://demo-crm.example/profile/password" });
  });
  it("двойной префикс на хосте WhatsApp — нет страницы", () => {
    expect(waRoute(WA, "/wa", WA, WA_ORIGIN, CRM)).toEqual({ kind: "not_found" });
  });
  it("на адресе CRM /wa ведёт на адрес WhatsApp, а без настройки — закрыт", () => {
    expect(waRoute("demo-crm.example", "/wa", WA, WA_ORIGIN, CRM)).toEqual({ kind: "redirect", to: "https://wa.demo-crm.example/" });
    expect(waRoute("demo-crm.example", "/wa", null, null, CRM)).toEqual({ kind: "not_found" });
    expect(waRoute("demo-crm.example", "/deals", WA, WA_ORIGIN, CRM)).toEqual({ kind: "pass" });
  });
  it("подменённый хост без настройки ничего не открывает", () => {
    expect(waRoute(WA, "/", null, null, CRM)).toEqual({ kind: "pass" });
  });
});

describe("подмена «/» → /wa делается правилом next.config, а не rewrite из proxy", () => {
  it("правило есть в next.config и совпадает с waRoute", async () => {
    const rewrites = await nextConfig.rewrites!();
    const before = Array.isArray(rewrites) ? rewrites : rewrites.beforeFiles;
    for (const r of SECTION_REWRITES) {
      const route = waRoute(WA, r.source, WA, WA_ORIGIN, CRM);
      expect(route).toEqual({ kind: "rewrite", to: r.destination });
      expect(before).toContainEqual({ source: r.source, has: [{ type: "header", key: SECTION_HEADER, value: r.section }], destination: r.destination });
    }
  });
});
