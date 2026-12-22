import { after } from "next/server";
import { sipuniEventSchema } from "@/lib/sipuni/events";
import { BodyTooLargeError, readBodyCapped } from "@/lib/server/api";
import { processSipuniEvent } from "@/lib/server/calls/events";
import { processPendingRecordings } from "@/lib/server/calls/recordings";
import { sipuniConfig, sipuniWebhookToken } from "@/lib/server/env";
import { errorFields, log } from "@/lib/server/log";
import { safeEqual } from "@/lib/server/request";

// События АТС Sipuni («Отправка событий АТС»). Sipuni шлёт GET с параметрами (можно и POST формой или JSON), по запросу
// на событие, и ждёт {"success": true} — иначе может приостановить отправку. Подписи нет: доказательство, что запрос
// от Sipuni, — длинный секрет в адресе (сравнение за постоянное время) и номер нашего кабинета. Нет секрета — отказ.
// GET с записью в базу здесь — особенность Sipuni: это не страница для браузера, а адрес для АТС (cookie не используются).

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY = 64 * 1024;

const reply = (success: boolean, status: number) => Response.json({ success }, { status, headers: { "Cache-Control": "no-store" } });

async function readParams(req: Request): Promise<Record<string, string> | null> {
  const out: Record<string, string> = {};
  const put = (k: string, v: unknown) => {
    if (typeof v === "string" && k.length <= 64 && !(k in out) && Object.keys(out).length < 60) out[k] = v;
    else if (typeof v === "number" && k.length <= 64 && !(k in out)) out[k] = String(v);
  };
  new URL(req.url).searchParams.forEach((v, k) => put(k, v));
  if (req.method === "POST") {
    let raw: Uint8Array;
    try {
      raw = await readBodyCapped(req, MAX_BODY);
    } catch (err) {
      if (err instanceof BodyTooLargeError) return null;
      throw err;
    }
    const text = Buffer.from(raw).toString("utf8");
    const type = req.headers.get("content-type") ?? "";
    if (type.includes("application/json")) {
      try {
        const j = JSON.parse(text) as unknown;
        if (j && typeof j === "object" && !Array.isArray(j)) for (const [k, v] of Object.entries(j)) put(k, v);
      } catch {
        return null;
      }
    } else {
      new URLSearchParams(text).forEach((v, k) => put(k, v));
    }
  }
  return out;
}

async function handle(req: Request, ctx: RouteContext<"/api/webhooks/sipuni/[token]">) {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const secret = sipuniWebhookToken();
  if (!secret) {
    log.error("sipuni_webhook_misconfigured", { request_id: requestId });
    return reply(false, 500);
  }
  const { token } = await ctx.params;
  if (!safeEqual(token, secret)) {
    log.warn("sipuni_webhook_rejected", { request_id: requestId });
    return reply(false, 404);
  }

  let params: Record<string, string> | null;
  try {
    params = await readParams(req);
  } catch (err) {
    log.warn("sipuni_webhook_unreadable", { request_id: requestId, ...errorFields(err) });
    return reply(false, 400);
  }
  if (!params) return reply(false, 413);

  // события другого кабинета (адрес вебхука ушёл не туда) — не наши
  const cabinet = sipuniConfig().user;
  if (cabinet && params.user_id && params.user_id !== cabinet) {
    log.warn("sipuni_foreign_cabinet", { request_id: requestId });
    return reply(false, 403);
  }
  const event = sipuniEventSchema.safeParse(params);
  if (!event.success) {
    // непонятное событие не останавливает поток событий АТС: отвечаем «принято» и пишем в журнал сервера
    log.warn("sipuni_event_invalid", { request_id: requestId, fields: event.error.issues.map((i) => i.path.join(".")).join(",").slice(0, 200) });
    return reply(true, 200);
  }

  const r = await processSipuniEvent(event.data, requestId);
  if (r.recordingCallId) {
    const id = r.recordingCallId;
    // запись у АТС появляется через несколько секунд после завершения; не успеет — докачает крон
    after(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      await processPendingRecordings({ ids: [id], budgetMs: 20_000, requestId }).catch(() => undefined);
    });
  }
  return r.ok ? reply(true, 200) : reply(false, 500);
}

export function GET(req: Request, ctx: RouteContext<"/api/webhooks/sipuni/[token]">) {
  return handle(req, ctx);
}

export function POST(req: Request, ctx: RouteContext<"/api/webhooks/sipuni/[token]">) {
  return handle(req, ctx);
}
