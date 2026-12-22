"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { logoutAction } from "@/app/(auth)/login/actions";
import { setSidebarAction } from "@/app/theme-actions";
import { Logo } from "@/components/ui/logo";
import { cn } from "@/lib/cn";
import { NotificationBell } from "@/components/notifications/bell";
import { Icon } from "./icons";
import type { NavItem } from "./nav";
import { SideNavLink } from "./nav-link";
import { ShiftToggle, type MyShiftProps } from "./shift-toggle";
import { ThemeToggle } from "./theme-toggle";

const iconButton = "inline-flex size-9 items-center justify-center rounded-pill text-muted hover:bg-sunken hover:text-ink";

/**
 * Боковое меню на компьютере. Кнопка вверху сворачивает его до полоски со значками и разворачивает обратно
 * (как боковая панель в AI-чатах). Выбор запоминается в cookie — сервер сразу рисует меню в нужном виде.
 */
export function Sidebar({
  main,
  admin,
  user,
  initialCollapsed,
  shift,
  extra,
  showBell = true,
  profileHref = "/profile",
  product = "CRM",
}: {
  /** подпись под логотипом: CRM или ERP */
  product?: "CRM" | "ERP";
  main: NavItem[];
  admin: NavItem[];
  user: { fullName: string; roleLabel: string };
  initialCollapsed: boolean;
  /** смена — только у тех, кто в круге новых заявок */
  shift: MyShiftProps | null;
  /** переходы в другую систему (CRM ⇄ ERP) — отдельной группой внизу меню */
  extra?: NavItem[];
  /** колокольчик напоминаний (в ERP его нет: напоминания ведут в CRM) */
  showBell?: boolean;
  /** профиль живёт в CRM: из ERP — полный адрес */
  profileHref?: string;
}) {
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [, startTransition] = useTransition();

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    startTransition(() => setSidebarAction(next));
  }

  const toggleLabel = collapsed ? "Показать меню" : "Скрыть меню";

  return (
    <aside
      className={cn(
        "hidden shrink-0 flex-col border-r border-rule bg-canvas transition-[width] duration-200 ease-out lg:sticky lg:top-0 lg:flex lg:h-dvh print:hidden",
        collapsed ? "w-[76px]" : "w-64",
      )}
      aria-label="Боковое меню"
    >
      <div className={cn("flex py-5", collapsed ? "flex-col items-center gap-3" : "items-center justify-between pl-5 pr-3")}>
        <Link href="/" aria-label="На главную">
          <Logo compact={collapsed} product={product} />
        </Link>
        <button type="button" onClick={toggle} className={iconButton} aria-label={toggleLabel} title={toggleLabel} aria-expanded={!collapsed}>
          <Icon name="sidebar" className="size-[18px]" />
        </button>
      </div>

      <nav className={cn("flex-1 space-y-1 overflow-y-auto", collapsed ? "px-2" : "px-3")} aria-label="Основное меню">
        {main.map((i) => (
          <SideNavLink key={i.href} href={i.href} label={i.label} icon={i.icon} badge={i.badge} collapsed={collapsed} />
        ))}
        {admin.length ? (
          <>
            {collapsed ? (
              <div className="mx-3 my-3 border-t border-rule" role="separator" />
            ) : (
              <div className="px-3.5 pb-1 pt-5 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Управление</div>
            )}
            {admin.map((i) => (
              <SideNavLink key={i.href} href={i.href} label={i.label} icon={i.icon} badge={i.badge} collapsed={collapsed} />
            ))}
          </>
        ) : null}
        {extra?.length ? (
          <>
            {collapsed ? (
              <div className="mx-3 my-3 border-t border-rule" role="separator" />
            ) : (
              <div className="px-3.5 pb-1 pt-5 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Переход</div>
            )}
            {extra.map((i) => (
              <SideNavLink key={i.href} href={i.href} label={i.label} icon={i.icon} collapsed={collapsed} />
            ))}
          </>
        ) : null}
      </nav>

      <div className="border-t border-rule p-3">
        {shift && !collapsed ? (
          <div className="mb-2">
            <ShiftToggle shift={shift} variant="sidebar" />
          </div>
        ) : null}
        {collapsed ? (
          <div className="flex flex-col items-center gap-1">
            {shift ? <ShiftToggle shift={shift} variant="collapsed" /> : null}
            <Link href={profileHref} className={iconButton} aria-label={`Профиль: ${user.fullName}`} title={`${user.fullName} · ${user.roleLabel}`}>
              <Icon name="user" className="size-[18px]" />
            </Link>
            {showBell ? <NotificationBell /> : null}
            <ThemeToggle />
            <form action={logoutAction}>
              <button type="submit" className={iconButton} aria-label="Выйти" title="Выйти">
                <Icon name="logout" className="size-[18px]" />
              </button>
            </form>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Link href={profileHref} className="min-w-0 flex-1 rounded-sm px-2 py-1.5 hover:bg-sunken">
              <div className="truncate text-sm font-semibold">{user.fullName}</div>
              <div className="text-xs text-subtle">{user.roleLabel}</div>
            </Link>
            {showBell ? <NotificationBell /> : null}
            <ThemeToggle />
            <form action={logoutAction}>
              <button type="submit" className={iconButton} aria-label="Выйти" title="Выйти">
                <Icon name="logout" className="size-[18px]" />
              </button>
            </form>
          </div>
        )}
      </div>
    </aside>
  );
}
