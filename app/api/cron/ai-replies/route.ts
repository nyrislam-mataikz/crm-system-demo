import { runDueAiJobs } from "@/lib/server/ai/responder";
import { optionalSecret } from "@/lib/server/env";
import { log } from "@/lib/server/log";
import { bearer, safeEqual } from "@/lib/server/request";

// ИИ-помощник: подстраховка очереди ответов (после перезапуска сервера таймеры в памяти теряются).
// Вызывает сам процесс CRM раз в 20 секунд (instrumentation.ts). Защита — секрет CRON_SECRET.

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: Request) {
  const secret = optionalSecret("CRON_SECRET");
  const token = bearer(req);
  if (!secret || !token || !safeEqual(token, secret)) {
    return new Response("unauthorized", { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const { processed } = await runDueAiJobs(requestId);
  if (processed) log.info("ai_replies_cron", { request_id: requestId, processed });
  return Response.json({ processed }, { headers: { "Cache-Control": "no-store" } });
}
