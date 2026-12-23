import "server-only";
import { createHmac } from "node:crypto";
import { cookies } from "next/headers";
import { totpCode } from "@/lib/demo/totp";
import { isProd } from "./env";
import { safeEqual } from "./request";
import type { createUserClient } from "./supabase/user";

/**
 * DEMO CRM: вход без пароля — на странице входа выбирают сотрудника. Включается DEMO_OPEN_LOGIN=on в .env.local.
 * SECURITY: любой, кто откроет адрес, войдёт любым сотрудником, в том числе руководителем. Только для демо
 * с вымышленными данными и без подключённых настоящих WhatsApp, АТС и ИИ; в интернете — только вместе с общим
 * кодом доступа (DEMO_ACCESS_CODE, ниже).
 * Права внутри (роли, RLS, второй фактор руководителя) не ослаблены — меняется только способ войти.
 */
export function demoOpenLogin(): boolean {
  return process.env.DEMO_OPEN_LOGIN === "on";
}

/** Ключ приложения-аутентификатора руководителя: подключает и записывает в .env.local npm run demo-seed. */
function adminTotpSecret(): string | null {
  const s = process.env.DEMO_ADMIN_TOTP_SECRET ?? "";
  return /^[A-Z2-7]{16,128}$/.test(s) ? s : null;
}

/**
 * Второй фактор руководителя «за него» — тот же код, что показало бы приложение на телефоне, поэтому сессия
 * получает настоящий aal2 и проверки в коде и в базе остаются прежними. false — ключа нет или он не подошёл
 * (базу пересоздали без demo-seed): тогда обычный ввод кода.
 */
export async function autoVerifyAdminTotp(supabase: Awaited<ReturnType<typeof createUserClient>>): Promise<boolean> {
  const secret = adminTotpSecret();
  if (!secret) return false;
  const { data } = await supabase.auth.mfa.listFactors();
  const factor = data?.totp?.[0];
  if (!factor) return false;
  // код текущего 30-секундного окна, затем следующего (сервер Auth принимает соседнее окно)
  for (const shift of [0, 30_000]) {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: totpCode(secret, Date.now() + shift) });
    if (!error) return true;
  }
  return false;
}

// ── Общий код доступа к демо (DEMO_ACCESS_CODE) ──
// Демо в интернете: без кода страница входа не показывает даже список сотрудников. Код один на всех, его отправляют
// вместе со ссылкой. Нет переменной — кода нет (демо на своём компьютере).

const ACCESS_COOKIE = "demo_access";

/** Код без пробелов и дефисов, заглавными: «k7pm-92qx» и «K7PM92QX» — одно и то же. */
const normalizeCode = (v: string) => v.replace(/[\s-]/g, "").toUpperCase();

function accessCode(): string | null {
  const c = normalizeCode(process.env.DEMO_ACCESS_CODE ?? "");
  return c.length >= 8 ? c : null;
}

/** В cookie — не сам код, а производная от него: смена кода сразу закрывает доступ всем, у кого был старый. */
const accessToken = (code: string) => createHmac("sha256", code).update("demo-access-v1").digest("base64url");

export function demoAccessRequired(): boolean {
  return accessCode() !== null;
}

/** Посетитель уже вводил верный код (или код не нужен). */
export async function hasDemoAccess(): Promise<boolean> {
  const code = accessCode();
  if (!code) return true;
  const got = (await cookies()).get(ACCESS_COOKIE)?.value ?? "";
  return safeEqual(got, accessToken(code));
}

export function isDemoAccessCode(input: string): boolean {
  const code = accessCode();
  return code !== null && safeEqual(normalizeCode(input), code);
}

export async function grantDemoAccess(): Promise<void> {
  const code = accessCode();
  if (!code) return;
  (await cookies()).set(ACCESS_COOKIE, accessToken(code), { httpOnly: true, secure: isProd, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30 });
}
