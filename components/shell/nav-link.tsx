"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChatUnreadBadge } from "@/components/inbox/chat-unread-badge";
import { TeamUnreadBadge } from "@/components/team/team-unread-badge";
import { cn } from "@/lib/cn";
import { Icon, type IconName } from "./icons";

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

type LinkProps = { href: string; label: string; icon: IconName; badge?: "chat_unread" | "team_unread" };

/** Пункт бокового меню. В свёрнутом меню — только значок, название — во всплывающей подсказке и для экранных дикторов. */
export function SideNavLink({ href, label, icon, badge, collapsed = false }: LinkProps & { collapsed?: boolean }) {
  const pathname = usePathname();
  const active = isActive(pathname, href);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      title={collapsed ? label : undefined}
      className={cn(
        "relative flex items-center rounded-pill text-sm font-medium transition-colors",
        collapsed ? "mx-auto size-11 justify-center" : "gap-3 px-3.5 py-2",
        active ? "bg-accent-soft text-accent" : "text-muted hover:bg-sunken hover:text-ink",
      )}
    >
      <Icon name={icon} className="size-[18px] shrink-0" />
      <span className={collapsed ? "sr-only" : "flex-1"}>{label}</span>
      {badge === "chat_unread" ? <ChatUnreadBadge className={collapsed ? "absolute -right-0.5 -top-0.5 scale-90" : undefined} /> : null}
      {badge === "team_unread" ? <TeamUnreadBadge className={collapsed ? "absolute -right-0.5 -top-0.5 scale-90" : undefined} /> : null}
    </Link>
  );
}

export function BottomNavLink({ href, label, icon, badge }: LinkProps) {
  const pathname = usePathname();
  const active = isActive(pathname, href);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn("relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium", active ? "text-accent" : "text-muted")}
    >
      <Icon name={icon} className="size-5" />
      {label}
      {badge === "chat_unread" ? <ChatUnreadBadge className="absolute left-1/2 top-1.5 ml-1.5" /> : null}
      {badge === "team_unread" ? <TeamUnreadBadge className="absolute left-1/2 top-1.5 ml-1.5" /> : null}
    </Link>
  );
}

/** Внутренний чат в шапке на телефоне (рядом с колокольчиком): значок с числом непрочитанных. */
export function TeamChatHeaderLink({ href = "/team" }: { href?: string }) {
  const pathname = usePathname();
  const active = isActive(pathname, href);
  return (
    <Link
      href={href}
      aria-label="Чат команды"
      title="Чат команды"
      aria-current={active ? "page" : undefined}
      className={cn("relative inline-flex size-9 items-center justify-center rounded-pill hover:bg-sunken", active ? "text-accent" : "text-muted")}
    >
      <Icon name="messages" className="size-[18px]" />
      <TeamUnreadBadge className="absolute -right-1 -top-1 scale-90" />
    </Link>
  );
}
