import { describe, expect, it } from "vitest";
import { staysInDeal } from "@/components/deal/leave-without-task-guard";

const ORIGIN = "https://crm.demo-crm.example";
const DEAL = "/deals/1033";
const stays = (href: string) => staysInDeal(new URL(href, ORIGIN), ORIGIN, DEAL);

describe("staysInDeal", () => {
  it("та же сделка и её страницы — не уход", () => {
    expect(stays("/deals/1033")).toBe(true);
    expect(stays("/deals/1033?tab=chat#x")).toBe(true);
    expect(stays("/deals/1033/kp/new")).toBe(true);
  });

  it("скачивание файла или записи звонка — не уход", () => {
    expect(stays("/api/deals/files/0b6c6a8e-0000-4000-8000-000000000000?download=1")).toBe(true);
  });

  it("другая сделка, список, другой сайт — уход", () => {
    expect(stays("/deals/10330")).toBe(false);
    expect(stays("/deals/1034")).toBe(false);
    expect(stays("/deals")).toBe(false);
    expect(stays("/contacts/1")).toBe(false);
    expect(stays("https://example.com/deals/1033")).toBe(false);
  });
});
