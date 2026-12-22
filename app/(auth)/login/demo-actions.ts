"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { homeFor } from "@/lib/domain/policy";
import { safeNext } from "@/lib/domain/safe-redirect";
import { auditEvent } from "@/lib/server/audit";
import { hasVerifiedTotp } from "@/lib/server/auth";
import { autoVerifyAdminTotp, demoOpenLogin } from "@/lib/server/demo-login";
import { errorFields, log } from "@/lib/server/log";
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
