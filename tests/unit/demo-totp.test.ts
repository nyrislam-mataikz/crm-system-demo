import { describe, expect, it } from "vitest";
import { totpCode } from "@/lib/demo/totp";

// Контрольные значения RFC 6238 (приложение B, SHA-1): ключ «12345678901234567890», последние 6 цифр 8-значного кода.
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("код руководителя в демо (TOTP)", () => {
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("t=%i → %s", (t, code) => {
    expect(totpCode(SECRET, t * 1000)).toBe(code);
  });

  it("внутри одного 30-секундного окна код тот же", () => {
    expect(totpCode(SECRET, 60_000)).toBe(totpCode(SECRET, 89_999));
  });

  it("не base32 — ошибка, а не неверный код", () => {
    expect(() => totpCode("not-base32!")).toThrow();
  });
});
