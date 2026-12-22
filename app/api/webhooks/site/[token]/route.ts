import { z } from "zod";
import { bizToday } from "@/lib/domain/dates";
import { isSiteTestRequest, normalizeSiteLead } from "@/lib/site-leads/normalize";
import { BodyTooLargeError, readBodyCapped } from "@/lib/server/api";
import { siteWebhookToken } from "@/lib/server/env";
import { errorFields, log } from "@/lib/server/log";
import { safeEqual } from "@/lib/server/request";
import { createAdminClient } from "@/lib/server/supabase/admin";

// Заявки с сайта: Tilda («Вебхук» в настройках форм) и калькулятор сайта. Tilda шлёт POST формой и ждёт ответ 200
// (при подключении — проверочный «test=test»). Подписи нет: доказательство — длинный секрет в адресе
// (сравнение за постоянное время). Нет секрета — приём выключен.

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY = 32 * 1024;

const ok = () => new Response("ok", { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
const fail = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

async function readParams(req: Request): Promise<Record<string, string> | null> {
  const out: Record<string, string> = {};
  const put = (k: string, v: unknown) => {
    if (k.length > 64 || k in out || Object.keys(out).length >= 60) return;
    if (typeof v === "string") out[k] = v;
    else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
  };
  let raw: Uint8Array;
  try {
    raw = await readBodyCapped(req, MAX_BODY);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return null;
    throw err;
  }
  const text = Buffer.from(raw).toString("utf8");
  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    const j = JSON.parse(text) as unknown;
    if (j && typeof j === "object" && !Array.isArray(j)) for (const [k, v] of Object.entries(j)) put(k, v);
  } else {
    new URLSearchParams(text).forEach((v, k) => put(k, v));
  }
  return out;
}

const resultSchema = z.object({ status: z.string(), deal_number: z.number().optional(), deal_created: z.boolean().optional() });

export async function POST(req: Request, ctx: RouteContext<"/api/webhooks/site/[token]">) {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const secret = siteWebhookToken();
  const { token } = await ctx.params;
  if (!secret || !safeEqual(token, secret)) {
    log.warn("site_webhook_rejected", { request_id: requestId, configured: Boolean(secret) });
    return fail(404);
  }

  let params: Record<string, string> | null;
  try {
    params = await readParams(req);
  } catch (err) {
    log.warn("site_webhook_unreadable", { request_id: requestId, ...errorFields(err) });
    return fail(400);
  }
  if (!params) return fail(413);
  if (isSiteTestRequest(params)) return ok();

  const lead = normalizeSiteLead(params, bizToday());
  if (!lead) {
    // без телефона и почты связаться не с кем; Tilda повторять не должна
    log.warn("site_lead_no_contact", { request_id: requestId, fields: Object.keys(params).join(",").slice(0, 200) });
    return ok();
  }

  const admin = createAdminClient({ actorId: null, actorKind: "webhook", requestId });
  const { data, error } = await admin.rpc("svc_ingest_site_lead", { p: lead });
  if (error) {
    log.error("site_lead_ingest_failed", { request_id: requestId, ...errorFields(error) });
    return fail(500); // Tilda повторит
  }
  const r = resultSchema.safeParse(data);
  log.info("site_lead", { request_id: requestId, status: r.data?.status, deal_number: r.data?.deal_number, deal_created: r.data?.deal_created });
  return ok();
}
