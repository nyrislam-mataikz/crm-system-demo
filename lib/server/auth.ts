import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { z } from "zod";
import { homeFor, type Aal, type Role } from "@/lib/domain/policy";
import { AppError } from "./errors";
import { getVerifiedClaims } from "./supabase/claims";
import { createUserClient } from "./supabase/user";

export type SessionUser = {
  id: string;
  role: Role;
  fullName: string;
  aal: Aal;
  mustChangePassword: boolean;
  /** Может сторнировать оплаты (галочка в «Команде»). */
  canReversePayments: boolean;
  /** «Продажи» или «Цех»: менеджер продаж ведёт только свои сделки, цех — все. */
  team: "sales" | "workshop";
};

const profileRow = z.object({
  id: z.uuid(),
  full_name: z.string(),
  role: z.enum(["admin", "manager", "measurer"]),
  active: z.boolean(),
  must_change_password: z.boolean(),
  can_reverse_payments: z.boolean(),
  team: z.enum(["sales", "workshop"]),
});

/**
 * Текущий пользователь (один раз на запрос). JWT проверяется по подписи (getVerifiedClaims),
 * роль и активность — ВСЕГДА из таблицы profiles (не из токена и не из metadata).
 * Отключённый сотрудник получает null сразу, не дожидаясь истечения токена.
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const supabase = await createUserClient();
  const claims = await getVerifiedClaims(supabase);
  if (!claims) return null;

  const { data: row } = await supabase
    .from("profiles")
    .select("id, full_name, role, active, must_change_password, can_reverse_payments, team")
    .eq("id", claims.sub)
    .maybeSingle();
  const parsed = profileRow.safeParse(row);
  if (!parsed.success || !parsed.data.active) return null;

  return {
    id: parsed.data.id,
    role: parsed.data.role,
    fullName: parsed.data.full_name,
    aal: claims.aal === "aal2" ? "aal2" : "aal1",
    mustChangePassword: parsed.data.must_change_password,
    canReversePayments: parsed.data.can_reverse_payments,
    team: parsed.data.team,
  };
});

/** Для страниц: нет сессии → на вход; временный пароль → обязательная смена. */
export async function requireUser(options: { allowPasswordChange?: boolean } = {}): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.mustChangePassword && !options.allowPasswordChange) redirect("/profile/password");
  return user;
}

/**
 * Есть ли у пользователя подтверждённый TOTP. listFactors() берёт пользователя у сервера Auth (проверено),
 * а не из cookie-сессии, как getAuthenticatorAssuranceLevel(). Решения о доступе всё равно принимаются по aal в JWT.
 */
export async function hasVerifiedTotp(supabase: Awaited<ReturnType<typeof createUserClient>>): Promise<boolean> {
  const { data } = await supabase.auth.mfa.listFactors();
  return (data?.totp ?? []).length > 0;
}

/** Куда отправить руководителя без второго фактора: подключить TOTP или ввести код. */
async function mfaRedirectTarget(): Promise<"/login/mfa" | "/login/mfa-setup"> {
  const supabase = await createUserClient();
  return (await hasVerifiedTotp(supabase)) ? "/login/mfa" : "/login/mfa-setup";
}

/** Для страниц: нужная роль, иначе — на свою главную. Руководитель без MFA — на подключение MFA. */
export async function requireRole<R extends Role>(...roles: R[]): Promise<SessionUser & { role: R }> {
  const user = await requireUser();
  if (user.role === "admin" && user.aal !== "aal2") redirect(await mfaRedirectTarget());
  if (!(roles as Role[]).includes(user.role)) redirect(homeFor(user.role));
  return user as SessionUser & { role: R };
}

/** Для Server Actions и маршрутов: не редиректит, а бросает AppError. */
export async function requireActor<R extends Role>(roles: readonly R[]): Promise<SessionUser & { role: R }> {
  const user = await getSessionUser();
  if (!user) throw new AppError("unauthenticated", "Сессия истекла — войдите снова.");
  if (user.mustChangePassword) throw new AppError("forbidden", "Сначала смените временный пароль.");
  if (user.role === "admin" && user.aal !== "aal2") {
    throw new AppError("forbidden", "Подтвердите вход кодом из приложения-аутентификатора.");
  }
  if (!(roles as readonly Role[]).includes(user.role)) {
    throw new AppError("forbidden", "Недостаточно прав для этого действия.");
  }
  return user as SessionUser & { role: R };
}
