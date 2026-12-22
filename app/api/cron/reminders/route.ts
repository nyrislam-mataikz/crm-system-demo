import { createAdminClient } from "@/lib/server/supabase/admin";
import { optionalSecret } from "@/lib/server/env";
import { errorFields, log } from "@/lib/server/log";
import { bearer, safeEqual } from "@/lib/server/request";
import { waWatchdog } from "@/lib/server/wa/watchdog";

// Напоминания (крон раз в 5 минут): генератор в базе раскладывает новые напоминания по колокольчикам,
// раздаёт по кругу заявки, ждавшие без ответственного (ночь, никого на смене), — тем, кто на смене;
// заодно убирает старые записи лимитов входа и проверяет, что WhatsApp на связи (lib/server/wa/watchdog). Защита — CRON_SECRET в Authorization: Bearer.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const secret = optionalSecret("CRON_SECRET");
  const token = bearer(req);
  if (!secret || !token || !safeEqual(token, secret)) {
    return new Response("unauthorized", { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  // сначала раздача (уведомление «Новая заявка» новому ответственному), потом напоминания
  const distributed = await admin.rpc("svc_distribute_lead_queue");
  const [created, cleaned] = await Promise.all([admin.rpc("svc_generate_reminders", {}), admin.rpc("svc_cleanup_limits")]);
  if (distributed.error || created.error || cleaned.error) {
    log.error("reminders_cron_failed", { request_id: requestId, ...errorFields(distributed.error ?? created.error ?? cleaned.error) });
    return Response.json({ ok: false }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
  const wa = await waWatchdog(requestId);
  log.info("reminders_cron", { request_id: requestId, distributed: distributed.data, created: created.data, cleaned: cleaned.data, wa });
  return Response.json({ ok: true, created: created.data }, { headers: { "Cache-Control": "no-store" } });
}
