import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { countUnreadNotifications } from "@/lib/server/dal/notifications";
import { getRequestId } from "@/lib/server/request";

// Число непрочитанных напоминаний для колокольчика (опрос раз в 30 с).

export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager", "measurer"]);
    return jsonNoStore({ unread: await countUnreadNotifications(user) });
  } catch (err) {
    return apiError(err, requestId, "me.unread");
  }
}
