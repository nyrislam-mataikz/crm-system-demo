import { describe, expect, it } from "vitest";
import { dealFileMime, dealFileView, formatFileSize } from "@/lib/domain/deal-files";
import { isSiteTestRequest, normalizeSiteLead } from "@/lib/site-leads/normalize";

describe("заявки с сайта (Tilda)", () => {
  it("проверочный запрос Tilda", () => {
    expect(isSiteTestRequest({ test: "test" })).toBe(true);
    expect(isSiteTestRequest({ test: "test", Phone: "87011234567" })).toBe(false);
  });

  it("форма Tilda: имя, телефон, остальное — в примечание; cookies не сохраняются", () => {
    const lead = normalizeSiteLead(
      {
        Name: "Асель",
        Phone: "+7 (701) 123-45-67",
        Doors: "3 двери",
        formname: "Расчёт стоимости",
        tranid: "1234567:890",
        formid: "form123",
        COOKIES: "_ga=GA1.1.1; tildauid=1",
        utm_source: "google.com",
      },
      "2026-10-29",
    )!;
    expect(lead.name).toBe("Асель");
    expect(lead.phone).toBe("+77011234567");
    expect(lead.title).toBe("Заявка с сайта: Расчёт стоимости");
    expect(lead.details).toContain("Doors: 3 двери");
    expect(lead.details).toContain("utm_source: google.com");
    expect(lead.details).not.toContain("tildauid");
    expect(JSON.stringify(lead.payload)).not.toContain("_ga");
    expect(lead.dedupe_key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("повтор Tilda с тем же номером заявки — тот же ключ", () => {
    const a = normalizeSiteLead({ Phone: "87011234567", tranid: "1:2" }, "2026-10-29")!;
    const b = normalizeSiteLead({ Phone: "87011234567", tranid: "1:2", Name: "x" }, "2026-10-30")!;
    expect(a.dedupe_key).toBe(b.dedupe_key);
  });

  it("без номера заявки: одинаковая отправка в тот же день — повтор, на другой день — новая", () => {
    const a = normalizeSiteLead({ phone: "87011234567", comment: "Двери" }, "2026-10-29")!;
    const b = normalizeSiteLead({ comment: "Двери", phone: "87011234567" }, "2026-10-29")!;
    const c = normalizeSiteLead({ phone: "87011234567", comment: "Двери" }, "2026-10-30")!;
    expect(a.dedupe_key).toBe(b.dedupe_key);
    expect(a.dedupe_key).not.toBe(c.dedupe_key);
  });

  it("калькулятор сайта (JSON) и русские названия полей", () => {
    const lead = normalizeSiteLead({ "Имя": "Ерлан", "Телефон": "8 702 554 97 93", page: "https://demo-crm.example/calc" }, "2026-10-29")!;
    expect(lead.phone).toBe("+77025549793");
    expect(lead.name).toBe("Ерлан");
    expect(lead.details).toContain("Страница: https://demo-crm.example/calc");
  });

  it("только почта — принимаем; ни телефона, ни почты — нет", () => {
    expect(normalizeSiteLead({ Email: "Client@Mail.ru" }, "2026-10-29")?.email).toBe("client@mail.ru");
    expect(normalizeSiteLead({ Name: "Без контактов", Comments: "Позвоните" }, "2026-10-29")).toBeNull();
  });

  it("нераспознанный телефон не теряется", () => {
    const lead = normalizeSiteLead({ Phone: "звоните вечером", Email: "a@b.kz" }, "2026-10-29")!;
    expect(lead.phone).toBeNull();
    expect(lead.details).toContain("Телефон (не распознан): звоните вечером");
  });

  it("управляющие символы вычищаются, длинные значения обрезаются", () => {
    const lead = normalizeSiteLead({ Phone: "87011234567", Comments: `a\u0000b${"x".repeat(5000)}` }, "2026-10-29")!;
    expect(lead.details).not.toContain("\u0000");
    expect(lead.details.length).toBeLessThanOrEqual(8000);
  });
});

describe("файлы сделки", () => {
  const ftyp = (brand: string) => new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftyp"), ...Buffer.from(brand), 0, 0, 0, 0]);

  it("тип — по содержимому", () => {
    expect(dealFileMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "application/pdf")).toBe("image/jpeg");
    expect(dealFileMime(ftyp("heic"))).toBe("image/heic");
    expect(dealFileMime(ftyp("qt  "))).toBe("video/quicktime");
    expect(dealFileMime(ftyp("isom"))).toBe("video/mp4");
    expect(dealFileMime(new TextEncoder().encode("%PDF-1.7"))).toBe("application/pdf");
  });

  it("неизвестное и опасное — «просто файл», только скачать", () => {
    expect(dealFileMime(new TextEncoder().encode("<svg onload=alert(1)>"), "image/svg+xml")).toBe("application/octet-stream");
    expect(dealFileMime(new TextEncoder().encode("<html>"), "text/html")).toBe("application/octet-stream");
    expect(dealFileView("application/octet-stream")).toBe("download");
    expect(dealFileView("image/heic")).toBe("download");
    expect(dealFileView("image/png")).toBe("image");
    expect(dealFileView("application/pdf")).toBe("inline");
  });

  it("размер по-русски", () => {
    expect(formatFileSize(512)).toBe("512 Б");
    expect(formatFileSize(2048)).toBe("2 КБ");
    expect(formatFileSize(3.5 * 1024 * 1024)).toBe("3,5 МБ");
  });
});
