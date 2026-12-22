import { describe, expect, it } from "vitest";
import { safeNext } from "@/lib/domain/safe-redirect";

describe("safeNext", () => {
  it("пропускает свои пути", () => {
    expect(safeNext("/deals")).toBe("/deals");
    expect(safeNext("/deals/1043")).toBe("/deals/1043");
    expect(safeNext("/m/abc-123")).toBe("/m/abc-123");
    expect(safeNext("/inbox?thread=5")).toBe("/inbox?thread=5");
    expect(safeNext("/team?c=0b6f3c1e-1d2a-4c5b-9e8f-112233445566")).toBe("/team?c=0b6f3c1e-1d2a-4c5b-9e8f-112233445566");
    expect(safeNext("/")).toBe("/");
  });

  it("отсекает открытый редирект", () => {
    for (const bad of [
      "//evil.com",
      "/\\evil.com",
      "%2F%2Fevil.com",
      "%2F%5Cevil.com",
      "https://evil.com",
      "javascript:alert(1)",
      "/unknown",
      "/teams",
      "/deals@evil.com",
      "",
      null,
    ]) {
      expect(safeNext(bad)).toBe("/");
    }
  });

  it("fallback можно задать", () => {
    expect(safeNext("//x", "/m")).toBe("/m");
  });
});
