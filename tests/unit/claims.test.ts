import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyAccessToken } from "@/lib/server/supabase/claims";

const SECRET = "s".repeat(64);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(payload: Record<string, unknown>, secret = SECRET, alg = "HS256") {
  const h = b64({ alg, typ: "JWT" });
  const p = b64(payload);
  const s = createHmac("sha256", secret).update(`${h}.${p}`).digest("base64url");
  return `${h}.${p}.${s}`;
}
const NOW = 1_800_000_000;
const ok = { sub: "11111111-1111-1111-1111-111111111111", role: "authenticated", aal: "aal2", email: "a@b.kz", exp: NOW + 600 };

describe("проверка сессии по подписи", () => {
  it("верная подпись и срок — данные сессии", () => {
    expect(verifyAccessToken(token(ok), SECRET, NOW)).toMatchObject({ sub: ok.sub, aal: "aal2", email: "a@b.kz" });
  });
  it("чужой секрет — отказ", () => {
    expect(verifyAccessToken(token(ok, "x".repeat(64)), SECRET, NOW)).toBeNull();
  });
  it("просроченный токен — отказ", () => {
    expect(verifyAccessToken(token({ ...ok, exp: NOW - 1 }), SECRET, NOW)).toBeNull();
  });
  it("подменённые данные — отказ", () => {
    const [h, , s] = token(ok).split(".");
    expect(verifyAccessToken(`${h}.${b64({ ...ok, aal: "aal2", sub: "22222222-2222-2222-2222-222222222222" })}.${s}`, SECRET, NOW)).toBeNull();
  });
  it("не та роль и не тот алгоритм — отказ", () => {
    expect(verifyAccessToken(token({ ...ok, role: "service_role" }), SECRET, NOW)).toBeNull();
    expect(verifyAccessToken(token(ok, SECRET, "none"), SECRET, NOW)).toBeNull();
    expect(verifyAccessToken("мусор", SECRET, NOW)).toBeNull();
  });
});
