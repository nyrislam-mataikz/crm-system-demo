import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { countTeamUnread } from "@/lib/server/dal/team-chat";
import { getRequestId } from "@/lib/server/request";

// Непрочитанные сообщения внутреннего чата — для значка в меню (опрос раз в 30 с).

export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager", "measurer"]);
    return jsonNoStore({ unread: await countTeamUnread(user) });
  } catch (err) {
    return apiError(err, requestId, "team.unread");
  }
}
