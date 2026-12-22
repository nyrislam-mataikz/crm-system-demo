import { describe, expect, it } from "vitest";
import { bucketLabel, resolvePeriod } from "@/lib/domain/periods";
import { count, money, moneyShort, pct, sourceLabel, talkTime } from "@/lib/reports/format";

// среда, 21.10.2026, 17:00 по Алматы
const NOW = new Date("2026-10-21T12:00:00Z");

describe("периоды рабочего стола и аналитики", () => {
  it("сегодня и вчера — границы дня по Алматы", () => {
    const t = resolvePeriod({ p: "today" }, NOW);
    expect([t.fromDate, t.toDate]).toEqual(["2026-10-21", "2026-10-21"]);
    expect(t.from).toBe("2026-10-20T19:00:00.000Z"); // 00:00 по Алматы
    expect(t.to).toBe("2026-10-21T19:00:00.000Z");
    expect(t.days).toBe(1);
    const y = resolvePeriod({ p: "yesterday" }, NOW);
    expect([y.fromDate, y.toDate]).toEqual(["2026-10-20", "2026-10-20"]);
  });

  it("сразу после полуночи по Алматы — уже новый день", () => {
    const t = resolvePeriod({ p: "today" }, new Date("2026-10-21T19:30:00Z")); // 00:30 22.10 по Алматы
    expect(t.fromDate).toBe("2026-10-22");
  });

  it("неделя — с понедельника, месяц — с 1-го числа, по сегодня", () => {
    const w = resolvePeriod({ p: "week" }, NOW);
    expect([w.fromDate, w.toDate, w.days]).toEqual(["2026-10-19", "2026-10-21", 3]);
    const m = resolvePeriod({ p: "month" }, NOW);
    expect([m.fromDate, m.toDate, m.days, m.bucket]).toEqual(["2026-10-01", "2026-10-21", 21, "day"]);
    // воскресенье — ещё та же неделя
    expect(resolvePeriod({ p: "week" }, new Date("2026-10-25T12:00:00Z")).fromDate).toBe("2026-10-19");
  });

  it("произвольный период: по порядку, не в будущем, не длиннее года; иначе — неделя", () => {
    const c = resolvePeriod({ p: "custom", from: "2026-01-01", to: "2026-10-21" }, NOW);
    expect([c.key, c.days, c.bucket]).toEqual(["custom", 294, "month"]);
    expect(resolvePeriod({ p: "custom", from: "2026-10-21", to: "2026-10-01" }, NOW).key).toBe("week");
    expect(resolvePeriod({ p: "custom", from: "2026-10-01", to: "2026-12-31" }, NOW).key).toBe("week");
    expect(resolvePeriod({ p: "custom", from: "2024-01-01", to: "2026-10-21" }, NOW).key).toBe("week");
    expect(resolvePeriod({ p: "custom", from: "2026-02-30", to: "2026-10-21" }, NOW).key).toBe("week");
    expect(resolvePeriod({ p: "nonsense" }, NOW).key).toBe("week");
  });

  it("разбивка графика и подписи точек", () => {
    expect(resolvePeriod({ p: "custom", from: "2026-06-01", to: "2026-10-21" }, NOW).bucket).toBe("week");
    expect(bucketLabel("2026-10-19", "day")).toBe("19.10");
    expect(bucketLabel("2026-10-19", "week")).toBe("с 19.10");
    expect(bucketLabel("2026-10-01", "month")).toBe("окт 2026");
  });
});

// в суммах — неразрывные пробелы (группы цифр не переносятся на другую строку): сравниваем без их различия
const plain = (s: string) => s.replace(/\s/g, " ");

describe("подписи цифр в отчётах", () => {
  it("деньги, количества, доли, время разговоров", () => {
    expect(plain(money(1250000))).toBe("1 250 000 ₸");
    expect(plain(money(1250000.5))).toBe("1 250 000,50 ₸");
    expect(plain(moneyShort(4746000))).toBe("4,7 млн ₸");
    expect(plain(moneyShort(850000))).toBe("850 тыс ₸");
    expect(plain(moneyShort(6000000))).toBe("6 млн ₸");
    expect(count(12871)).toBe("12 871");
    expect(pct(1, 3)).toBe("33%");
    expect(pct(1, 500)).toBe("<1%");
    expect(pct(0, 0)).toBe("0%");
    expect(talkTime(45)).toBe("45 сек");
    expect(talkTime(2700)).toBe("45 мин");
    expect(talkTime(11520)).toBe("3 ч 12 мин");
  });

  it("источник сделки без повтора мессенджера", () => {
    expect(sourceLabel("Звонок", null)).toBe("Звонок");
    expect(sourceLabel("WhatsApp", "Новый номер")).toBe("WhatsApp · Новый номер");
    expect(sourceLabel("Instagram", "Instagram demo.doors")).toBe("Instagram demo.doors");
  });
});
