"use server";

import { redirect } from "next/navigation";
import { totpCodeSchema } from "@/lib/validation/auth";
import { auditEvent } from "@/lib/server/audit";
import { getSessionUser } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { errorFields, log } from "@/lib/server/log";
import { lockMessage } from "@/lib/domain/lockout";
import { clearLoginFailures, lockedUntil, rateLimit, recordLoginFailure, rlKey } from "@/lib/server/rate-limit";
import { getClientIp, getRequestId } from "@/lib/server/request";
import { createUserClient } from "@/lib/server/supabase/user";

// MFA обязательна для руководителя. Действия работают на уровне aal1, поэтому не используют defineAction
// (тот требует aal2 у руководителя), но так же проверяют сессию, роль, ввод и лимиты.

export type EnrollResult = { ok: true; factorId: string; qrSrc: string; secret: string } | { ok: false; message: string };
export type VerifyState = { error?: string };

function toQrSrc(qr: string): string {
  return qr.startsWith("data:") ? qr : `data:image/svg+xml;utf-8,${encodeURIComponent(qr)}`;
}

/** Подключение приложения: считается каждая попытка (10 в час). */
async function enrollLimited(userId: string, requestId: string): Promise<string | null> {
  try {
    await rateLimit(rlKey("mfa_enroll", userId), 10, 3600, requestId);
    return null;
  } catch (err) {
    if (err instanceof AppError && err.code === "rate_limited") return "Слишком много попыток. Попробуйте через час.";
    return "Сервис временно недоступен. Попробуйте позже.";
  }
}

// Неверные коды — та же ступенчатая пауза, что у пароля: после каждых 5 неудач 1, 3, 5, 15, 30 мин, дальше +30.
const MFA_STEP = 5;

async function verifyLocked(userId: string, requestId: string): Promise<string | null> {
  try {
    const until = await lockedUntil(rlKey("mfa_verify", userId), requestId);
    return until ? lockMessage(until) : null;
  } catch {
    return "Сервис временно недоступен. Попробуйте позже.";
  }
}

async function verifyFailed(userId: string, requestId: string): Promise<string | null> {
  try {
    const until = await recordLoginFailure(rlKey("mfa_verify", userId), MFA_STEP, requestId);
    return until ? lockMessage(until) : null;
  } catch {
    return null;
  }
}

export async function startTotpEnrollAction(): Promise<EnrollResult> {
  const requestId = await getRequestId();
  const user = await getSessionUser();
  if (!user || user.role !== "admin") return { ok: false, message: "Нет доступа." };
  const limitMsg = await enrollLimited(user.id, requestId);
  if (limitMsg) return { ok: false, message: limitMsg };

  try {
    const supabase = await createUserClient();
    const { data: factors } = await supabase.auth.mfa.listFactors();
    if ((factors?.totp ?? []).length > 0) return { ok: false, message: "Приложение уже подключено — войдите с кодом." };
    // брошенные незавершённые попытки подключения убираем
    for (const f of factors?.all ?? []) {
      if (f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: "totp",
      issuer: "DEMO CRM",
      friendlyName: `DEMO CRM ${new Date().toISOString().slice(0, 10)}`,
    });
    if (error || !data) {
      log.warn("mfa_enroll_failed", { request_id: requestId, ...errorFields(error) });
      return { ok: false, message: "Не удалось начать подключение. Попробуйте ещё раз." };
    }
    return { ok: true, factorId: data.id, qrSrc: toQrSrc(data.totp.qr_code), secret: data.totp.secret };
  } catch (err) {
    log.error("mfa_enroll_failed", { request_id: requestId, ...errorFields(err) });
    return { ok: false, message: "Не удалось начать подключение. Попробуйте ещё раз." };
  }
}

export async function confirmTotpEnrollAction(_prev: VerifyState, formData: FormData): Promise<VerifyState> {
  const requestId = await getRequestId();
  const user = await getSessionUser();
  if (!user || user.role !== "admin") return { error: "Нет доступа." };
  const code = totpCodeSchema.safeParse(formData.get("code"));
  const factorId = formData.get("factorId");
  if (!code.success || typeof factorId !== "string" || !/^[0-9a-f-]{36}$/.test(factorId)) return { error: "Введите 6 цифр из приложения." };
  const limitMsg = await verifyLocked(user.id, requestId);
  if (limitMsg) return { error: limitMsg };

  const supabase = await createUserClient();
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.data });
  if (error) {
    const lock = await verifyFailed(user.id, requestId);
    await auditEvent({ action: "auth.mfa_failed", actorId: user.id, ip: await getClientIp(), requestId });
    return { error: lock ?? "Код не подошёл. Проверьте время на телефоне и введите новый код." };
  }
  await clearLoginFailures(rlKey("mfa_verify", user.id), requestId);
  await auditEvent({ action: "auth.mfa_enrolled", actorId: user.id, ip: await getClientIp(), requestId });
  redirect("/");
}

export async function verifyTotpAction(_prev: VerifyState, formData: FormData): Promise<VerifyState> {
  const requestId = await getRequestId();
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const code = totpCodeSchema.safeParse(formData.get("code"));
  if (!code.success) return { error: "Введите 6 цифр из приложения." };
  const limitMsg = await verifyLocked(user.id, requestId);
  if (limitMsg) return { error: limitMsg };

  const supabase = await createUserClient();
  const { data: factors } = await supabase.auth.mfa.listFactors();
  const factor = factors?.totp?.[0];
  if (!factor) redirect("/login/mfa-setup");
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.data });
  if (error) {
    const lock = await verifyFailed(user.id, requestId);
    await auditEvent({ action: "auth.mfa_failed", actorId: user.id, ip: await getClientIp(), requestId });
    return { error: lock ?? "Код не подошёл. Введите новый код из приложения." };
  }
  await clearLoginFailures(rlKey("mfa_verify", user.id), requestId);
  await auditEvent({ action: "auth.mfa_verified", actorId: user.id, ip: await getClientIp(), requestId });
  redirect("/");
}
