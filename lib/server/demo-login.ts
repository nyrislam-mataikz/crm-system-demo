import "server-only";
import { totpCode } from "@/lib/demo/totp";
import type { createUserClient } from "./supabase/user";

/**
 * DEMO CRM: вход без пароля — на странице входа выбирают сотрудника. Включается DEMO_OPEN_LOGIN=on в .env.local.
 * SECURITY: любой, кто откроет адрес, войдёт любым сотрудником, в том числе руководителем. Только для демо
 * с вымышленными данными и без подключённых настоящих WhatsApp, АТС и ИИ; не выкладывать в интернет с этим флагом.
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
