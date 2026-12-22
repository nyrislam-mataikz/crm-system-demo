import { describe, expect, it } from "vitest";
import { quoteDocDefinition, renderQuotePdf } from "@/lib/server/quotes/pdf";

const input = {
  number: "1037-1",
  date: "2026-11-16",
  validUntil: "2026-11-30",
  client: { name: "Тестовый Клиент", phone: "+77010000000", address: "Алматы, ул. Пример, 1" },
  manager: { name: "Менеджер" },
  lines: [
    { kind: "door" as const, spec: { coating: "eco" as const, leaves: 1 as const, widthMm: 800, heightMm: 2100, options: ["glass" as const], hinges: 3 as const, room: "Спальня", note: null }, qty: 2, price: "250000.00", hardware: true },
    { kind: "item" as const, name: "Фурнитура", details: ["Ручка", "3 скрытые петли"], size: null, qty: 2, unit: "set" as const, price: "44000.00", code: "hw.hinges.3" },
  ],
  discountPercent: "10.00",
  totals: { subtotal: "588000.00", discountAmount: "58800.00", total: "529200.00" },
  notes: "Цвет согласовывается после замера.",
  prepaymentPercent: "70.00",
  productionTermDays: 21,
};

describe("PDF КП", () => {
  it("альбомный макет DEMO: обложка, таблица, итоги со скидкой, условия в шапке", async () => {
    const doc = quoteDocDefinition(input);
    expect(doc.info?.title).toBe("DEMO — КП № 1037-1");
    expect(doc.pageOrientation).toBe("landscape");
    const text = JSON.stringify(doc.content);
    expect(text).toContain("КОММЕРЧЕСКОЕ");
    expect(text).toContain("Одинарная дверь");
    expect(text).toContain("2100*800");
    expect(text).toMatch(/ОБЩАЯ СУММА: 588.000 тг/);
    expect(text).toMatch(/СО СКИДКОЙ 10%: 529.200 тг/);
    // как в образце генератора КП: объект на обложке и техническое описание под таблицей
    expect(text).toContain("Объект: Алматы, ул. Пример, 1");
    expect(text).toContain("ТЕХНИЧЕСКОЕ ОПИСАНИЕ КОНСТРУКЦИИ");
    expect(text).toContain("LVL-брус");
    const header = typeof doc.header === "function" ? JSON.stringify(doc.header(2, 3, { width: 842, height: 595, orientation: "landscape" })) : "";
    expect(header).toContain("70% предоплата, 30% при получении");
    expect(header).toContain("21 рабочий день");
    expect(header).toContain("30.11.2026");
    const bytes = await renderQuotePdf(input);
    expect(bytes.byteLength).toBeGreaterThan(100_000);
    expect(Buffer.from(bytes.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    // обложка + хотя бы одна страница таблицы
    const pages = Buffer.from(bytes).toString("latin1").match(/\/Type \/Page[^s]/g)?.length ?? 0;
    expect(pages).toBeGreaterThanOrEqual(2);
  }, 30_000);

  it("без обложки: заголовок с номером, клиентом и объектом над таблицей, шапка и нумерация с первой страницы; без техописания", () => {
    const doc = quoteDocDefinition({ ...input, cover: false, techSpec: false });
    const text = JSON.stringify(doc.content);
    expect(text).toContain("КОММЕРЧЕСКОЕ ПРЕДЛОЖЕНИЕ");
    expect(text).toContain("№ 1037-1 от 16.11.2026   ·   Клиент: Тестовый Клиент   ·   Объект: Алматы, ул. Пример, 1");
    expect(text).not.toContain("ТЕХНИЧЕСКОЕ ОПИСАНИЕ КОНСТРУКЦИИ");
    const size = { width: 842, height: 595, orientation: "landscape" as const };
    const header = typeof doc.header === "function" ? JSON.stringify(doc.header(1, 2, size)) : "";
    expect(header).toContain("Условия сотрудничества");
    const footer = typeof doc.footer === "function" ? JSON.stringify(doc.footer(1, 2, size)) : "";
    expect(footer).toContain("1 / 2");
  });
});

describe("условия КП", () => {
  it("оплата, гарантия 36 мес, срок изготовления и срок действия", async () => {
    const { quoteConditions, percentLabel, workDaysLabel } = await import("@/lib/domain/quotes");
    expect(quoteConditions({ prepaymentPercent: "70.00", productionTermDays: 21, validUntil: "2026-12-14" })).toEqual([
      "Оплата: 70% предоплата, 30% при получении",
      "Гарантия качества – 36 мес",
      "Срок изготовления – 21 рабочий день",
      "Предложение действительно до 14.12.2026",
    ]);
    expect(quoteConditions({ prepaymentPercent: "50.00", productionTermDays: null, validUntil: null })).toHaveLength(2);
    expect(percentLabel("12.50")).toBe("12,5");
    expect(workDaysLabel(3)).toBe("3 рабочих дня");
    expect(workDaysLabel(12)).toBe("12 рабочих дней");
  });
});
