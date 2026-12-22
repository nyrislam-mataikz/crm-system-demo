import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { countAwaitingThreads } from "@/lib/server/dal/chats";
import { getRequestId } from "@/lib/server/request";

// Число чатов без ответа для значка в меню (опрос раз в 30 с): менеджеру — его и неразобранные, руководителю — все.

export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager"]);
    return jsonNoStore({ awaiting: await countAwaitingThreads(user) });
  } catch (err) {
    return apiError(err, requestId, "chats.unread");
  }
}
