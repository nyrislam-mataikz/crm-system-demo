import { processPendingMedia } from "@/lib/server/chat/media";
import { purgeExpiredChatFiles } from "@/lib/server/chat/retention";
import { purgeExpiredTeamFiles } from "@/lib/server/team/media";
import { optionalSecret } from "@/lib/server/env";
import { log } from "@/lib/server/log";
import { bearer, safeEqual } from "@/lib/server/request";

// Докачка файлов переписки, которые не успели скачаться сразу, и удаление файлов переписки и внутреннего чата
// по сроку хранения (крон раз в 5 минут).
// Защита — секрет CRON_SECRET в заголовке Authorization: Bearer. Нет секрета на сервере — маршрут выключен.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const secret = optionalSecret("CRON_SECRET");
  const token = bearer(req);
  if (!secret || !token || !safeEqual(token, secret)) {
    return new Response("unauthorized", { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const stats = await processPendingMedia({ limit: 10, budgetMs: 40_000, requestId });
  const { purged } = await purgeExpiredChatFiles({ requestId });
  const team = await purgeExpiredTeamFiles({ requestId });
  log.info("chat_media_cron", { request_id: requestId, stored: stats.stored, other: stats.other, purged, team_purged: team.purged });
  return Response.json({ ...stats, purged }, { headers: { "Cache-Control": "no-store" } });
}
