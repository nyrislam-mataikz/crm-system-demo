import { processPendingRecordings } from "@/lib/server/calls/recordings";
import { optionalSecret } from "@/lib/server/env";
import { errorFields, log } from "@/lib/server/log";
import { bearer, safeEqual } from "@/lib/server/request";
import { createAdminClient } from "@/lib/server/supabase/admin";

// Докачка записей разговоров, которые АТС ещё не отдала сразу после звонка, и закрытие зависших звонков (крон раз в 5 минут).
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
  // звонки, по которым АТС так и не прислала завершение: неотвеченные — через 10 минут, разговоры — через 4 часа
  const admin = createAdminClient({ actorId: null, actorKind: "cron", requestId });
  const { data: closed, error } = await admin.rpc("svc_close_stale_calls", { p_ringing_s: 600, p_talk_s: 4 * 3600 });
  if (error) log.error("calls_stale_close_failed", { request_id: requestId, ...errorFields(error) });
  const stats = await processPendingRecordings({ limit: 10, budgetMs: 45_000, requestId });
  log.info("call_recordings_cron", { request_id: requestId, stored: stats.stored, other: stats.other, stale_closed: typeof closed === "number" ? closed : 0 });
  return Response.json({ ...stats, staleClosed: typeof closed === "number" ? closed : 0 }, { headers: { "Cache-Control": "no-store" } });
}
