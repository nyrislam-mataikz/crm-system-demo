import Link from "next/link";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { logoutAction } from "@/app/(auth)/login/actions";
import { CallPopup } from "@/components/calls/call-popup";
import { Softphone } from "@/components/calls/softphone";
import { NotificationBell } from "@/components/notifications/bell";
import { Logo } from "@/components/ui/logo";
import { ToastProvider } from "@/components/ui/toast";
import { isWorkTime } from "@/lib/ai/dialog";
import type { SessionUser } from "@/lib/server/auth";
import { erpOrigin } from "@/lib/server/env";
import { getSettings } from "@/lib/server/dal/settings";
import { getMyShift } from "@/lib/server/dal/shifts";
import { Icon } from "./icons";
import { navFor } from "./nav";
import { BottomNavLink, TeamChatHeaderLink } from "./nav-link";
import { ShiftBanner, ShiftToggle } from "./shift-toggle";
import { Sidebar } from "./sidebar";
import { ThemeToggle } from "./theme-toggle";

/** «09:00» + 30 → «09:30». */
function addMinutesToTime(hhmm: string, minutes: number): string {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const t = Math.min(h * 60 + m + minutes, 23 * 60 + 59);
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

export const ROLE_LABEL = { admin: "Руководитель", manager: "Менеджер", measurer: "Замерщик" } as const;

/** Оболочка CRM для руководителя и менеджеров: боковое меню на ПК (можно свернуть), шапка и нижняя панель на телефоне. */
export async function AppShell({ user, children }: { user: SessionUser; children: ReactNode }) {
  const nav = navFor(user.role, user.team);
  const mobileItems = nav.main.filter((i) => i.mobile);
  const [cookieStore, myShift, settings] = await Promise.all([cookies(), getMyShift(user), getSettings(user)]);
  const collapsed = cookieStore.get("sidebar")?.value === "collapsed";
  // кнопка смены — только тем, кто в круге новых заявок; напоминание «вы не на смене» — в рабочее время
  const shift = myShift.inRotation ? { onShift: myShift.onShift, since: myShift.since, late: myShift.late, ended: myShift.ended } : null;
  const remindShift = shift !== null && !shift.onShift && isWorkTime(new Date(), { days: settings.workDays, start: settings.workStart, end: settings.workEnd });
  const graceEnd = addMinutesToTime(settings.workStart, settings.shiftGraceMinutes);
  // ERP (KPI, зарплата, расходы, цех) — на своём адресе; ссылка руководителю и всем, у кого там есть свой раздел
  const erp = erpOrigin();
  const extra = erp && (user.role === "admin" || user.role === "manager") ? [{ href: erp, label: "ERP", icon: "external" as const, roles: ["admin", "manager"] as const }] : [];

  return (
    // уведомления — на всю оболочку
    <ToastProvider>
      <div className="min-h-dvh lg:flex">
        <Sidebar main={nav.main} admin={nav.admin} extra={extra} user={{ fullName: user.fullName, roleLabel: ROLE_LABEL[user.role] }} initialCollapsed={collapsed} shift={shift} />

      <div className="flex min-h-dvh min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-rule bg-canvas/95 px-4 py-3 backdrop-blur lg:hidden print:hidden">
          <Link href="/" aria-label="На главную">
            <Logo compact />
          </Link>
          <div className="flex items-center gap-1">
            {shift ? <ShiftToggle shift={shift} variant="header" /> : null}
            <TeamChatHeaderLink />
            <NotificationBell />
            <ThemeToggle />
            <Link href="/profile" className="inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken" aria-label="Профиль">
              <Icon name="user" className="size-[18px]" />
            </Link>
          </div>
        </header>

        <main className="flex-1 px-4 pb-24 pt-5 sm:px-6 lg:px-8 lg:pb-10 lg:pt-8 print:p-0">
          {remindShift ? <ShiftBanner workStart={settings.workStart} lateShare={settings.lateLeadShare} graceEnd={graceEnd} /> : null}
          {children}
          <CallPopup />
          <Softphone />
        </main>

        {mobileItems.length > 1 ? (
          <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-rule bg-canvas/95 backdrop-blur lg:hidden print:hidden" aria-label="Нижнее меню">
            {mobileItems.map((i) => (
              <BottomNavLink key={i.href} href={i.href} label={i.label} icon={i.icon} badge={i.badge} />
            ))}
            <BottomNavLink href="/more" label="Ещё" icon="menu" />
          </nav>
        ) : null}
      </div>
      </div>
    </ToastProvider>
  );
}

/** Облегчённая оболочка для замерщика: только шапка, всё крупно — работа с телефона на объекте. */
export function FieldShell({ user, children }: { user: SessionUser; children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-sunken print:bg-canvas">
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-rule bg-canvas px-4 py-3 print:hidden">
        <Link href="/m" aria-label="Мои замеры">
          <Logo compact />
        </Link>
        <div className="flex items-center gap-1">
          <span className="mr-1 hidden text-sm text-muted sm:inline">{user.fullName}</span>
          <TeamChatHeaderLink href="/m/team" />
          <NotificationBell />
          <ThemeToggle />
          <form action={logoutAction}>
            <button type="submit" className="inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken" aria-label="Выйти">
              <Icon name="logout" className="size-[18px]" />
            </button>
          </form>
        </div>
      </header>
      <main className="mx-auto w-full max-w-xl px-4 pb-10 pt-4 print:max-w-none print:p-0">
        <ToastProvider>{children}</ToastProvider>
      </main>
    </div>
  );
}
