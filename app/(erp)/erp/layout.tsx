import type { Metadata } from "next";
import Link from "next/link";
import { ErpShell } from "@/components/shell/erp-shell";
import { Logo } from "@/components/ui/logo";
import { requireUser } from "@/lib/server/auth";
import { appOrigin, erpOrigin } from "@/lib/server/env";
import { notFound } from "next/navigation";

export const metadata: Metadata = { title: { default: "DEMO ERP", template: "%s · DEMO ERP" } };

/**
 * Раздел ERP (erp.demo-crm.example, в приложении — /erp). Защита здесь — для удобства; каждая страница и действие
 * проверяют роль ещё раз сами. Без ERP_ORIGIN раздел закрыт (proxy.ts отдаёт 404 раньше).
 */
export default async function ErpLayout({ children }: { children: React.ReactNode }) {
  if (!erpOrigin()) notFound();
  const user = await requireUser();
  const crm = appOrigin();
  if (user.role === "measurer") {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <Logo compact />
        <p className="font-display text-lg font-semibold">ERP для замерщика не предусмотрена</p>
        <p className="max-w-sm text-sm text-muted">Ваши замеры — в CRM.</p>
        <Link href={`${crm}/m`} className="text-accent hover:underline">
          Открыть CRM
        </Link>
      </div>
    );
  }
  return (
    <ErpShell user={user} crmOrigin={crm}>
      {children}
    </ErpShell>
  );
}
