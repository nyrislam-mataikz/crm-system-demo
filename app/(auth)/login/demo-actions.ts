"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { homeFor } from "@/lib/domain/policy";
import { safeNext } from "@/lib/domain/safe-redirect";
import { auditEvent } from "@/lib/server/audit";
import { hasVerifiedTotp } from "@/lib/server/auth";
import { lockMessage } from "@/lib/domain/lockout";
import { autoVerifyAdminTotp, demoOpenLogin, grantDemoAccess, hasDemoAccess, isDemoAccessCode } from "@/lib/server/demo-login";
import { errorFields, log } from "@/lib/server/log";
import { clearLoginFailures, lockedUntil, recordLoginFailure, rlKey } from "@/lib/server/rate-limit";
import { getClientIp, getRequestId, getUserAgent } from "@/lib/server/request";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { createUserClient } from "@/lib/server/supabase/user";

export type DemoLoginState = { error?: string };

const inputSchema = z.strictObject({ userId: z.uuid(), next: z.string().max(300).optional() });

/**
 * DEMO CRM: вход выбранным сотрудником без пароля (см. lib/server/demo-login.ts). Работает только при DEMO_OPEN_LOGIN=on.
 * SECURITY: сотрудника выбирает сам посетитель — это и есть смысл демо-входа; проверяем лишь, что он есть и не отключён.
 * Сессия создаётся одноразовой ссылкой входа (без письма), дальше всё как при обычном входе.
 */
export async function demoLoginAction(_prev: DemoLoginState, formData: FormData): Promise<DemoLoginState> {
  if (!demoOpenLogin()) return { error: "Быстрый вход выключен." };
  // общий код доступа проверяется и здесь: действие можно вызвать и в обход страницы
  if (!(await hasDemoAccess())) return { error: "Сначала введите код доступа к демо." };
  const requestId = await getRequestId();
  const parsed = inputSchema.safeParse({ userId: formData.get("userId"), next: formData.get("next") || undefined });
  if (!parsed.success) return { error: "Выберите сотрудника." };
  const { userId, next } = parsed.data;

  let destination: string;
  try {
    const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
    const { data: profile } = await admin
      .from("profiles")
      .select("id, role, active, must_change_password")
      .eq("id", userId)
      .maybeSingle<{ id: string; role: "admin" | "manager" | "measurer"; active: boolean; must_change_password: boolean }>();
    if (!profile || !profile.active) return { error: "Этот сотрудник отключён." };
    const { data: authUser } = await admin.auth.admin.getUserById(profile.id);
    const email = authUser.user?.email;
    if (!email) return { error: "Вход временно недоступен." };

    // паролей в демо нет — «временный пароль» нового сотрудника снимаем, иначе его отправило бы на смену пароля
    if (profile.must_change_password) {
      await admin.from("profiles").update({ must_change_password: false }).eq("id", profile.id);
    }

    const { data: link, error: linkErr } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (linkErr || !link.properties?.hashed_token) throw linkErr ?? new Error("generateLink: нет токена");
    const supabase = await createUserClient();
    const { error: otpErr } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: link.properties.hashed_token });
    if (otpErr) throw otpErr;

    await auditEvent({
      action: "auth.login_succeeded",
      actorId: profile.id,
      meta: { method: "demo" },
      ip: await getClientIp(),
      userAgent: await getUserAgent(),
      requestId,
    });

    if (profile.role === "admin" && !(await autoVerifyAdminTotp(supabase))) {
      destination = (await hasVerifiedTotp(supabase)) ? "/login/mfa" : "/login/mfa-setup";
    } else {
      destination = safeNext(next, homeFor(profile.role));
    }
  } catch (err) {
    log.error("demo_login_failed", { request_id: requestId, ...errorFields(err) });
    return { error: "Вход временно недоступен. Попробуйте ещё раз." };
  }
  redirect(destination);
}

const codeSchema = z.strictObject({ code: z.string().min(1).max(64), next: z.string().max(300).optional() });
// неверные коды — ступенчатая пауза по IP, как у обычного входа (после каждых 10 неудач)
const CODE_STEP = 10;

/** Общий код доступа к демо (DEMO_ACCESS_CODE): верный — cookie на 30 дней и список сотрудников. */
export async function demoAccessAction(_prev: DemoLoginState, formData: FormData): Promise<DemoLoginState> {
  if (!demoOpenLogin()) return { error: "Быстрый вход выключен." };
  const requestId = await getRequestId();
  const parsed = codeSchema.safeParse({ code: formData.get("code"), next: formData.get("next") || undefined });
  if (!parsed.success) return { error: "Введите код доступа." };
  const ip = await getClientIp();
  const key = rlKey("demo_code_ip", ip ?? "unknown");
  try {
    const until = await lockedUntil(key, requestId);
    if (until) return { error: lockMessage(until) };
    if (!isDemoAccessCode(parsed.data.code)) {
      const lock = await recordLoginFailure(key, CODE_STEP, requestId);
      await auditEvent({ action: "auth.login_failed", actorId: null, actorKind: "system", meta: { reason: "demo_code" }, ip, userAgent: await getUserAgent(), requestId });
      return { error: lock ? `Код не подошёл. ${lockMessage(lock)}` : "Код не подошёл." };
    }
    await clearLoginFailures(key, requestId);
    await grantDemoAccess();
  } catch (err) {
    log.error("demo_access_failed", { request_id: requestId, ...errorFields(err) });
    return { error: "Вход временно недоступен. Попробуйте позже." };
  }
  redirect(parsed.data.next ? `/login?next=${encodeURIComponent(parsed.data.next)}` : "/login");
}
