import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { listTeamChats } from "@/lib/server/dal/team-chat";
import { getRequestId } from "@/lib/server/request";

// Внутренний чат: список чатов сотрудника (опрос раз в 10 с). Видимость — RLS.

export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager", "measurer"]);
    const items = await listTeamChats(user);
    return jsonNoStore({ items, unread: items.reduce((s, c) => s + c.unread, 0) });
  } catch (err) {
    return apiError(err, requestId, "team.chats");
  }
}
