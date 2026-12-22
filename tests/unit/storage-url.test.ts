import { afterEach, describe, expect, it } from "vitest";
import { storagePublicOrigin, toPublicStorageUrl } from "@/lib/server/env";

const ENV = { ...process.env };
afterEach(() => {
  process.env = { ...ENV };
});

describe("публичный адрес файлов", () => {
  it("на сервере ссылка с внутреннего адреса переезжает на files-домен, путь и токен сохраняются", () => {
    process.env.SUPABASE_PUBLIC_URL = "https://files.demo-crm.example/storage/v1";
    const signed = "http://127.0.0.1:8000/storage/v1/object/sign/chat-media/chat/a/2026/10/x.jpg?token=abc.def";
    expect(toPublicStorageUrl(signed)).toBe("https://files.demo-crm.example/storage/v1/object/sign/chat-media/chat/a/2026/10/x.jpg?token=abc.def");
    expect(storagePublicOrigin()).toBe("https://files.demo-crm.example");
  });
  it("локально без SUPABASE_PUBLIC_URL — ссылка как есть", () => {
    delete process.env.SUPABASE_PUBLIC_URL;
    Object.assign(process.env, {
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_PUBLISHABLE_KEY: "p".repeat(32),
      SUPABASE_SECRET_KEY: "s".repeat(32),
      APP_ORIGIN: "http://localhost:3100",
      RATE_LIMIT_HMAC_KEY: "h".repeat(32),
    });
    expect(toPublicStorageUrl("http://127.0.0.1:54321/storage/v1/object/sign/b/p?token=t")).toBe("http://127.0.0.1:54321/storage/v1/object/sign/b/p?token=t");
  });
});
