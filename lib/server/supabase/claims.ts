import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

// Проверка сессии без похода в сервис входа. Токен доступа (JWT, HS256) подписан секретом Supabase —
// проверяем подпись и срок прямо здесь. Сервис входа на своём сервере отвечал 230–360 мс на каждую проверку,
// а на страницу их было две. Отзыв доступа не страдает: активность сотрудника читается из profiles на каждом
// запросе (getSessionUser), выход — удаляет cookie. Нет секрета (локальная разработка) — проверка через getClaims().

export type Claims = { sub: string; aal?: string; email?: string; role?: string; exp?: number };

/** Подпись HS256 и срок токена. null — подпись не сошлась, токен просрочен или не того вида. */
export function verifyAccessToken(token: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): Claims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  let header: { alg?: string };
  let payload: Claims & { aud?: string | string[] };
  try {
    header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (header.alg !== "HS256") return null;
  const expected = createHmac("sha256", secret).update(`${h}.${p}`).digest();
  const given = Buffer.from(s, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) return null;
  if (typeof payload.sub !== "string" || payload.role !== "authenticated") return null;
  return { sub: payload.sub, aal: payload.aal, email: payload.email, role: payload.role, exp: payload.exp };
}

function tokenAlg(token: string): string | null {
  try {
    return (JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8")) as { alg?: string }).alg ?? null;
  } catch {
    return null;
  }
}

function jwtSecret(): string | null {
  const v = process.env.SUPABASE_JWT_SECRET;
  return typeof v === "string" && v.length >= 32 ? v : null;
}

/**
 * Проверенные данные сессии. getSession() читает cookie и сам обновляет просроченный токен
 * (обращение к сервису входа — только тогда), подпись проверяем мы.
 */
export async function getVerifiedClaims(supabase: SupabaseClient): Promise<Claims | null> {
  const secret = jwtSecret();
  if (secret) {
    const { data, error } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (error || !token) return null;
    // ключи подписи сменили на асимметричные (не HS256) — проверяем стандартно, а не выкидываем всех из системы
    if (tokenAlg(token) === "HS256") return verifyAccessToken(token, secret);
  }
  const { data, error } = await supabase.auth.getClaims();
  const c = data?.claims;
  if (error || !c || typeof c.sub !== "string") return null;
  return { sub: c.sub, aal: typeof c.aal === "string" ? c.aal : undefined, email: typeof c.email === "string" ? c.email : undefined };
}
