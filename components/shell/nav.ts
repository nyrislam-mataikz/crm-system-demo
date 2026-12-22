import type { Role } from "@/lib/domain/policy";
import type { IconName } from "./icons";

/** money — раздел о продажах и деньгах: цеху не показываем (цены от цеха скрыты). */
export type NavItem = { href: string; label: string; icon: IconName; roles: readonly Role[]; mobile?: boolean; badge?: "chat_unread" | "team_unread"; money?: boolean };

// Видимость меню — удобство, не защита: каждая страница и действие проверяют роль сами.
export const NAV_MAIN: NavItem[] = [
  { href: "/", label: "Главная", icon: "home", roles: ["admin", "manager"], mobile: true },
  { href: "/deals", label: "Сделки", icon: "deals", roles: ["admin", "manager"], mobile: true },
  { href: "/inbox", label: "Чаты", icon: "chat", roles: ["admin", "manager"], mobile: true, badge: "chat_unread" },
  // внутренний чат: на телефоне — значок в шапке (нижняя панель занята), в «Ещё» — тоже
  { href: "/team", label: "Чат команды", icon: "messages", roles: ["admin", "manager"], badge: "team_unread" },
  { href: "/tasks", label: "Задачи", icon: "tasks", roles: ["admin", "manager"], mobile: true },
  { href: "/measurements", label: "Замеры", icon: "ruler", roles: ["admin", "manager"] },
  { href: "/contacts", label: "Клиенты", icon: "contacts", roles: ["admin", "manager"] },
  { href: "/files", label: "Файлы", icon: "folder", roles: ["admin", "manager"] },
  { href: "/search", label: "Поиск", icon: "search", roles: ["admin", "manager"], mobile: true },
  { href: "/desktop", label: "Рабочий стол", icon: "gauge", roles: ["admin", "manager"], money: true },
  { href: "/analytics", label: "Аналитика", icon: "chart", roles: ["admin", "manager"], money: true },
];

export const NAV_ADMIN: NavItem[] = [
  { href: "/admin/users", label: "Команда", icon: "team", roles: ["admin"] },
  { href: "/admin/pipeline", label: "Воронки", icon: "pipeline", roles: ["admin"] },
  { href: "/admin/settings", label: "Настройки", icon: "settings", roles: ["admin"] },
  { href: "/admin/pricing", label: "Прайс КП", icon: "receipt", roles: ["admin"] },
  { href: "/admin/whatsapp", label: "WhatsApp", icon: "plug", roles: ["admin"] },
  { href: "/admin/ai", label: "ИИ", icon: "sparkle", roles: ["admin"] },
  { href: "/admin/telephony", label: "Телефония", icon: "phone", roles: ["admin"] },
  { href: "/admin/audit", label: "Журнал действий", icon: "audit", roles: ["admin"] },
];

export function navFor(role: Role, team?: "sales" | "workshop") {
  return {
    main: NAV_MAIN.filter((i) => i.roles.includes(role) && !(i.money && role === "manager" && team === "workshop")),
    admin: NAV_ADMIN.filter((i) => i.roles.includes(role)),
  };
}
