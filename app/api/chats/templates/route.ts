import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { listChatTemplates } from "@/lib/server/dal/chat-templates";
import { getRequestId } from "@/lib/server/request";

// Скрипты в переписке — для кнопки «Скрипты» у поля сообщения. Только сотрудникам, без кэширования.

export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager"]);
    return jsonNoStore({ items: await listChatTemplates(user) });
  } catch (err) {
    return apiError(err, requestId, "chats.templates");
  }
}
