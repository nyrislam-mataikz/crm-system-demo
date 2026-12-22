import { beforeAll, describe, expect, it } from "vitest";

// Проверка Origin для POST-маршрутов API: запросы со страниц CRM и раздела WhatsApp (wa.demo-crm.example) проходят, чужие — нет.
let assertSameOrigin: (req: Request) => void;

beforeAll(async () => {
  process.env.SUPABASE_URL = "http://127.0.0.1:54321";
  process.env.SUPABASE_PUBLISHABLE_KEY = "test-publishable-key-0000000000";
  process.env.SUPABASE_SECRET_KEY = "test-secret-key-000000000000000";
  process.env.RATE_LIMIT_HMAC_KEY = "test-rate-limit-hmac-key-0000000000000";
  process.env.APP_ORIGIN = "http://localhost:3100";
  process.env.WA_ORIGIN = "http://wa.localhost:3100";
  ({ assertSameOrigin } = await import("@/lib/server/request"));
});

const req = (origin: string | null) => new Request("http://localhost:3100/api/x", { method: "POST", headers: origin ? { origin } : {} });
const status = (origin: string | null) => {
  try {
    assertSameOrigin(req(origin));
    return 200;
  } catch (e) {
    return e instanceof Response ? e.status : 500;
  }
};

describe("assertSameOrigin", () => {
  it("пропускает CRM и раздел WhatsApp", () => {
    expect(status("http://localhost:3100")).toBe(200);
    expect(status("http://wa.localhost:3100")).toBe(200);
  });
  it("отклоняет чужой, пустой и похожий адрес", () => {
    expect(status("http://evil.localhost:3100")).toBe(403);
    expect(status("http://localhost:3100.evil.com")).toBe(403);
    expect(status(null)).toBe(403);
  });
});
