import Link from "next/link";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { Logo } from "@/components/ui/logo";
import { ToastProvider } from "@/components/ui/toast";
import type { SessionUser } from "@/lib/server/auth";
import { ROLE_LABEL } from "./app-shell";
import { erpNavFor } from "./erp-nav";
import { Icon } from "./icons";
import { BottomNavLink } from "./nav-link";
import { Sidebar } from "./sidebar";
import { ThemeToggle } from "./theme-toggle";

/**
 * Оболочка ERP: то же боковое меню и шапка, что в CRM, но свои разделы и без звонилки, смен и колокольчика
 * (напоминания ведут в CRM). Ссылка «CRM» — обратно на адрес CRM.
 */
export async function ErpShell({ user, crmOrigin, children }: { user: SessionUser; crmOrigin: string; children: ReactNode }) {
  const main = erpNavFor(user.role, user.team);
  const mobileItems = main.filter((i) => i.mobile);
  const collapsed = (await cookies()).get("sidebar")?.value === "collapsed";
  const extra = [{ href: crmOrigin, label: "CRM", icon: "external" as const, roles: ["admin", "manager"] as const }];

  return (
    <ToastProvider>
      <div className="min-h-dvh lg:flex">
        <Sidebar product="ERP" main={main} admin={[]} extra={extra} user={{ fullName: user.fullName, roleLabel: `${ROLE_LABEL[user.role]} · ERP` }} initialCollapsed={collapsed} shift={null} showBell={false} profileHref={`${crmOrigin}/profile`} />

        <div className="flex min-h-dvh min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex items-center justify-between border-b border-rule bg-canvas/95 px-4 py-3 backdrop-blur lg:hidden print:hidden">
            <Link href="/" aria-label="На главную ERP" className="flex items-center gap-2">
              <Logo compact product="ERP" />
              <span className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">ERP</span>
            </Link>
            <div className="flex items-center gap-1">
              <ThemeToggle />
              <Link href={`${crmOrigin}/profile`} className="inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken" aria-label="Профиль">
                <Icon name="user" className="size-[18px]" />
              </Link>
            </div>
          </header>

          <main className="flex-1 px-4 pb-24 pt-5 sm:px-6 lg:px-8 lg:pb-10 lg:pt-8 print:p-0">{children}</main>

          <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-rule bg-canvas/95 backdrop-blur lg:hidden print:hidden" aria-label="Нижнее меню">
            {mobileItems.map((i) => (
              <BottomNavLink key={i.href} href={i.href} label={i.label} icon={i.icon} />
            ))}
            <BottomNavLink href="/more" label="Ещё" icon="menu" />
          </nav>
        </div>
      </div>
    </ToastProvider>
  );
}
