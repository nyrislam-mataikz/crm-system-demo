import "server-only";
import { headers } from "next/headers";
import { requireRole, requireUser, type SessionUser } from "./auth";
import { waHost } from "./env";

/**
 * Запрос пришёл с адреса WhatsApp для менеджеров (wa.demo-crm.example)? Там все сотрудники видят все чаты компании
 * (решение заказчика 18.11), в CRM — только переписку своих сделок. Хост — из x-forwarded-host (nginx ставит его сам,
 * подделку перезаписывает) или Host. Подмена хоста ничего лишнего не даёт: тот же сотрудник с тем же входом и так
 * может открыть адрес WhatsApp.
 */
export async function isWaRequest(): Promise<boolean> {
  const wa = waHost();
  if (!wa) return false;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  return host !== null && host.toLowerCase() === wa.toLowerCase();
}

/**
 * Сотрудник раздела WhatsApp: менеджер (в т.ч. цех) или руководитель (с MFA). Замерщику — null: страница скажет, что
 * раздел не для него, а не уведёт молча на адрес CRM (так делал бы requireRole → «/m»).
 */
export async function requireWaStaff(): Promise<(SessionUser & { role: "admin" | "manager" }) | null> {
  const user = await requireUser();
  if (user.role !== "admin" && user.role !== "manager") return null;
  return requireRole("admin", "manager");
}
