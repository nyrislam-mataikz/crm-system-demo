"use server";

import { redirect } from "next/navigation";
import { lockMessage } from "@/lib/domain/lockout";
import { homeFor } from "@/lib/domain/policy";
import { safeNext } from "@/lib/domain/safe-redirect";
import { loginSchema } from "@/lib/validation/auth";
import { auditEvent } from "@/lib/server/audit";
import { hasVerifiedTotp } from "@/lib/server/auth";
import { errorFields, log } from "@/lib/server/log";
import { clearLoginFailures, lockedUntil, recordLoginFailure, rlKey } from "@/lib/server/rate-limit";
import { getClientIp, getRequestId, getUserAgent } from "@/lib/server/request";
import { getVerifiedClaims } from "@/lib/server/supabase/claims";
import { createUserClient } from "@/lib/server/supabase/user";

export type LoginState = { error?: string };

// Одна и та же ошибка для «нет такой почты», «неверный пароль» и «отключён» — нельзя перебирать аккаунты.
const GENERIC_ERROR = "Неверная почта или пароль.";

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const requestId = await getRequestId();
  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    next: formData.get("next") || undefined,
  });
  if (!parsed.success) return { error: GENERIC_ERROR };
  const { email, password, next } = parsed.data;

  const ip = await getClientIp();
  const userAgent = await getUserAgent();
  const emailKey = rlKey("login_email_fail", email);
  const ipKey = rlKey("login_ip_fail", ip ?? "unknown");
  // Ступенчатая пауза только за НЕУДАЧИ: по почте — после каждых 5 подряд (1, 3, 5, 15, 30 мин, дальше +30),
  // по IP — после каждых 25 (офис сидит за одним адресом: ошибка одного сотрудника не блокирует остальных).
  const EMAIL_STEP = 5;
  const IP_STEP = 25;
  const recordFailed = async (): Promise<Date | null> => {
    const [byEmail, byIp] = await Promise.all([recordLoginFailure(emailKey, EMAIL_STEP, requestId), recordLoginFailure(ipKey, IP_STEP, requestId)]);
    return byEmail ?? byIp;
  };

  // Свой лимит срабатывает раньше лимита Supabase Auth (тот видит IP нашего сервера, а не клиента).
  try {
    const [byIp, byEmail] = await Promise.all([lockedUntil(ipKey, requestId), lockedUntil(emailKey, requestId)]);
    const until = [byIp, byEmail].filter((d): d is Date => d !== null).sort((a, b) => b.getTime() - a.getTime())[0];
    if (until) {
      await auditEvent({ action: "auth.rate_limited", actorId: null, actorKind: "system", meta: { account: emailKey }, ip, userAgent, requestId });
      return { error: lockMessage(until) };
    }
  } catch {
    return { error: "Вход временно недоступен. Попробуйте позже." };
  }

  let destination: string;
  try {
    const supabase = await createUserClient();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error || !data.user) {
      const until = await recordFailed();
      await auditEvent({ action: "auth.login_failed", actorId: null, actorKind: "system", meta: { account: emailKey }, ip, userAgent, requestId });
      // сразу говорим о паузе, если эта неудача её включила
      return { error: until ? `${GENERIC_ERROR} ${lockMessage(until)}` : GENERIC_ERROR };
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("id, role, active")
      .eq("id", data.user.id)
      .maybeSingle<{ id: string; role: "admin" | "manager" | "measurer"; active: boolean }>();

    if (!profile || !profile.active) {
      await recordFailed();
      await supabase.auth.signOut({ scope: "local" });
      await auditEvent({ action: "auth.login_failed", actorId: data.user.id, meta: { reason: "inactive" }, ip, userAgent, requestId });
      return { error: GENERIC_ERROR };
    }

    await auditEvent({ action: "auth.login_succeeded", actorId: profile.id, ip, userAgent, requestId });
    await clearLoginFailures(emailKey, requestId);

    if (profile.role === "admin") {
      // руководителю обязателен второй фактор
      destination = (await hasVerifiedTotp(supabase)) ? "/login/mfa" : "/login/mfa-setup";
    } else {
      destination = safeNext(next, homeFor(profile.role));
    }
  } catch (err) {
    log.error("login_failed_internal", { request_id: requestId, ...errorFields(err) });
    return { error: "Вход временно недоступен. Попробуйте позже." };
  }

  redirect(destination);
}

export async function logoutAction(): Promise<void> {
  const requestId = await getRequestId();
  try {
    const supabase = await createUserClient();
    const sub = (await getVerifiedClaims(supabase))?.sub;
    await supabase.auth.signOut({ scope: "local" });
    if (typeof sub === "string") await auditEvent({ action: "auth.logout", actorId: sub, requestId });
  } catch (err) {
    log.warn("logout_failed", { request_id: requestId, ...errorFields(err) });
  }
  redirect("/login");
}
