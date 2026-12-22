"use server";

import { redirect } from "next/navigation";
import { homeFor } from "@/lib/domain/policy";
import { changePasswordSchema } from "@/lib/validation/auth";
import { auditEvent } from "@/lib/server/audit";
import { getSessionUser } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { errorFields, log } from "@/lib/server/log";
import { rateLimit, rlKey } from "@/lib/server/rate-limit";
import { getClientIp, getRequestId } from "@/lib/server/request";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { getVerifiedClaims } from "@/lib/server/supabase/claims";
import { createUserClient } from "@/lib/server/supabase/user";
import { verifyPassword } from "@/lib/server/supabase/verify-password";

export type PasswordState = { error?: string; fieldErrors?: Record<string, string>; done?: boolean };

export async function changePasswordAction(_prev: PasswordState, formData: FormData): Promise<PasswordState> {
  const requestId = await getRequestId();
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.role === "admin" && user.aal !== "aal2") redirect("/login/mfa");

  const parsed = changePasswordSchema.safeParse({
    current: formData.get("current"),
    next: formData.get("next"),
    confirm: formData.get("confirm"),
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) fieldErrors[String(i.path[0] ?? "_")] ??= i.message;
    return { fieldErrors };
  }

  try {
    await rateLimit(rlKey("password_change", user.id), 5, 3600, requestId);
  } catch (err) {
    return { error: err instanceof AppError ? err.message : "Попробуйте позже." };
  }

  const supabase = await createUserClient();
  const email = (await getVerifiedClaims(supabase))?.email;
  if (typeof email !== "string") return { error: "Сессия истекла — войдите снова." };

  if (!(await verifyPassword(email, parsed.data.current))) {
    return { fieldErrors: { current: "Текущий пароль неверный." } };
  }
  if (parsed.data.current === parsed.data.next) {
    return { fieldErrors: { next: "Новый пароль должен отличаться от текущего." } };
  }

  const { error } = await supabase.auth.updateUser({ password: parsed.data.next });
  if (error) {
    log.warn("password_change_failed", { request_id: requestId, ...errorFields(error) });
    return { error: "Не удалось сменить пароль. Попробуйте другой пароль." };
  }
  // все остальные устройства выходят из системы
  await supabase.auth.signOut({ scope: "others" });

  if (user.mustChangePassword) {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error: flagErr } = await admin.from("profiles").update({ must_change_password: false }).eq("id", user.id);
    if (flagErr) log.error("password_flag_clear_failed", { request_id: requestId, ...errorFields(flagErr) });
  }
  await auditEvent({ action: "auth.password_changed", actorId: user.id, ip: await getClientIp(), requestId });

  if (user.mustChangePassword) redirect(homeFor(user.role));
  return { done: true };
}
