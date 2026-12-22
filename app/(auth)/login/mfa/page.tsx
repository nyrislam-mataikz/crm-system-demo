import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Logo } from "@/components/ui/logo";
import { homeFor } from "@/lib/domain/policy";
import { getSessionUser, hasVerifiedTotp } from "@/lib/server/auth";
import { isErpRequest } from "@/lib/server/erp-host";
import { createUserClient } from "@/lib/server/supabase/user";
import { logoutAction } from "../actions";
import { CodeForm } from "../code-form";
import { verifyTotpAction } from "../mfa-actions";

export const metadata: Metadata = { title: "Подтверждение входа" };

export default async function MfaPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.aal === "aal2") redirect(homeFor(user.role));
  const supabase = await createUserClient();
  if (!(await hasVerifiedTotp(supabase))) redirect(user.role === "admin" ? "/login/mfa-setup" : homeFor(user.role));
  const erp = await isErpRequest();

  return (
    <main className="flex min-h-dvh items-center justify-center bg-sunken px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <Logo product={erp ? "ERP" : "CRM"} />
        </div>
        <div className="rounded-lg border border-rule bg-raised p-6 shadow-sm sm:p-8">
          <h1 className="mb-1 font-display text-xl font-semibold tracking-display">Подтверждение входа</h1>
          <p className="mb-6 text-sm text-muted">Откройте приложение-аутентификатор и введите код для DEMO CRM.</p>
          <CodeForm action={verifyTotpAction} />
        </div>
        <form action={logoutAction} className="mt-6 text-center">
          <button type="submit" className="text-sm text-muted underline-offset-4 hover:underline">
            Выйти
          </button>
        </form>
      </div>
    </main>
  );
}
