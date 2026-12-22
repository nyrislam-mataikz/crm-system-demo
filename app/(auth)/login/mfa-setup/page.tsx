import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Logo } from "@/components/ui/logo";
import { homeFor } from "@/lib/domain/policy";
import { getSessionUser, hasVerifiedTotp } from "@/lib/server/auth";
import { isErpRequest } from "@/lib/server/erp-host";
import { createUserClient } from "@/lib/server/supabase/user";
import { logoutAction } from "../actions";
import { MfaSetup } from "./mfa-setup";

export const metadata: Metadata = { title: "Защита входа" };

export default async function MfaSetupPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.role !== "admin" || user.aal === "aal2") redirect(homeFor(user.role));
  const supabase = await createUserClient();
  if (await hasVerifiedTotp(supabase)) redirect("/login/mfa");
  const erp = await isErpRequest();

  return (
    <main className="flex min-h-dvh items-center justify-center bg-sunken px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <Logo product={erp ? "ERP" : "CRM"} />
        </div>
        <div className="rounded-lg border border-rule bg-raised p-6 shadow-sm sm:p-8">
          <h1 className="mb-1 font-display text-xl font-semibold tracking-display">Защитите вход руководителя</h1>
          <p className="mb-6 text-sm text-muted">
            У руководителя доступ ко всем данным, поэтому вход подтверждается кодом из приложения на телефоне
            (Google Authenticator, Microsoft Authenticator и т. п.). Настраивается один раз.
          </p>
          <MfaSetup />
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
