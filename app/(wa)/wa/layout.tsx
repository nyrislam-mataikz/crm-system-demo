import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { logoutAction } from "@/app/(auth)/login/actions";
import { Icon } from "@/components/shell/icons";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { Logo } from "@/components/ui/logo";
import { ToastProvider } from "@/components/ui/toast";
import { Card, EmptyState } from "@/components/ui/card";
import { coreEnv } from "@/lib/server/env";
import { isWaRequest, requireWaStaff } from "@/lib/server/wa-host";

export const metadata: Metadata = { title: { absolute: "WhatsApp · DEMO" } };

/**
 * WhatsApp для менеджеров (wa.demo-crm.example): только переписка на весь экран, вход по логину CRM, то же подключение
 * WhatsApp, что у CRM. Все сотрудники видят все чаты компании. Открывается только на своём адресе.
 */
export default async function WaLayout({ children }: { children: ReactNode }) {
  if (!(await isWaRequest())) notFound();
  const user = await requireWaStaff();
  const crm = new URL(coreEnv().APP_ORIGIN).origin;
  if (!user) {
    return (
      <main className="flex min-h-dvh items-start justify-center bg-canvas p-4">
        <Card className="mt-10 w-full max-w-xl">
          <EmptyState
            title="Этот раздел — для менеджеров"
            text="Переписка WhatsApp на этом адресе открыта менеджерам и руководителям. Ваша работа — в CRM."
            action={
              <a href={crm} className="font-semibold text-accent hover:underline">
                Открыть CRM
              </a>
            }
          />
        </Card>
      </main>
    );
  }
  return (
    <ToastProvider>
      <div className="flex h-dvh flex-col bg-canvas">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-rule px-3 sm:px-4">
          <Logo compact />
          <span className="rounded-pill bg-wa px-2.5 py-0.5 text-xs font-semibold text-wa-fg">WhatsApp</span>
          <span className="ml-auto hidden truncate text-sm text-muted sm:inline">{user.fullName}</span>
          <a href={crm} target="_blank" rel="noopener" className="rounded-pill px-3 py-1.5 text-sm font-semibold text-accent hover:bg-sunken" title="Открыть CRM в новой вкладке">
            CRM ↗
          </a>
          <ThemeToggle />
          <form action={logoutAction}>
            <button type="submit" className="inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken hover:text-ink" aria-label="Выйти" title="Выйти">
              <Icon name="logout" className="size-[18px]" />
            </button>
          </form>
        </header>
        {/* звонилки здесь нет (её соединение — на адресе CRM): кнопка звонка звонит через Sipuni — сначала на
            внутренний номер менеджера, потом клиенту */}
        <main className="min-h-0 flex-1 p-2 sm:p-3">{children}</main>
      </div>
    </ToastProvider>
  );
}
