import { after } from "next/server";
import { z } from "zod";
import { wellFormedDeep } from "@/lib/text";
import { bridgeChannelSchema, bridgeEnvelopeSchema } from "@/lib/wa/schema";
import { BodyTooLargeError, readBodyCapped } from "@/lib/server/api";
import { enqueueAiReplies } from "@/lib/server/ai/responder";
import { processPendingMedia } from "@/lib/server/chat/media";
import { waWebhookToken } from "@/lib/server/env";
import { errorFields, log } from "@/lib/server/log";
import { bearer, safeEqual } from "@/lib/server/request";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { emptyOutcome, mergeOutcomes, parseBridgeMessage, parseBridgeStatus, processMessages, processStatuses } from "@/lib/server/wazzup/webhook";

// События моста WhatsApp (wa-bridge, этот же сервер): состояние канала, сообщения, статусы доставки.
// Доказательство, что запрос от моста, — общий секрет в заголовке (сравнение за постоянное время).
// Канал узнаётся по номеру: существующий канал WhatsApp (из Wazzup) переводится на мост, чаты и сделки остаются.

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MAX_BODY = 8 * 1024 * 1024;

const adoptResult = z.object({ channel_id: z.uuid(), adopted: z.boolean(), created: z.boolean() });

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const secret = waWebhookToken();
  if (!secret) return text("misconfigured", 500);
  const token = bearer(req);
  if (!token || !safeEqual(token, secret)) {
    log.warn("wa_webhook_rejected", { request_id: requestId });
    return text("not found", 404);
  }

  let raw: Uint8Array;
  try {
    raw = await readBodyCapped(req, MAX_BODY);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return text("too large", 413);
    return text("bad request", 400);
  }
  let json: unknown;
  try {
    json = wellFormedDeep(JSON.parse(Buffer.from(raw).toString("utf8")));
  } catch {
    return text("bad request", 400);
  }
  const envelope = bridgeEnvelopeSchema.safeParse(json);
  if (!envelope.success) return text("bad request", 400);
  const e = envelope.data;

  const admin = createAdminClient({ actorId: null, actorKind: "webhook", requestId });
  let outcome = emptyOutcome();
  let channelExternalId: string | null = null;

  const ch = e.channel === undefined ? null : bridgeChannelSchema.safeParse(e.channel);
  if (ch && !ch.success) return text("bad request", 400);
  if (ch) {
    const { data, error } = await admin.rpc("svc_adopt_wa_channel", {
      p_external_id: ch.data.external_id,
      p_plain_id: ch.data.plain_id,
      p_state: ch.data.state,
      p_label: ch.data.name ? `WhatsApp ${ch.data.name}` : null,
    });
    if (error) {
      log.error("wa_channel_failed", { request_id: requestId, ...errorFields(error) });
      return text("retry", 500);
    }
    const r = adoptResult.parse(data);
    channelExternalId = ch.data.external_id;
    if (r.adopted || r.created) log.info("wa_channel_bound", { request_id: requestId, adopted: r.adopted, created: r.created, state: ch.data.state });
  }

  try {
    if (e.messages?.length) {
      if (!channelExternalId) return text("bad request", 400);
      const items = e.messages.map((m) => (m && typeof m === "object" ? { ...(m as Record<string, unknown>), channel_external_id: channelExternalId } : m));
      outcome = mergeOutcomes(outcome, await processMessages(admin, items, requestId, parseBridgeMessage, "wa_messages"));
    }
    if (e.statuses?.length) outcome = mergeOutcomes(outcome, await processStatuses(admin, e.statuses, requestId, parseBridgeStatus, "wa_statuses"));
  } catch (err) {
    outcome.ok = false;
    log.error("wa_webhook_crashed", { request_id: requestId, ...errorFields(err) });
  }

  const mediaIds = outcome.mediaMessageIds;
  if (mediaIds.length) {
    // файлы — после ответа (не успеем — докачает крон)
    after(async () => {
      try {
        await processPendingMedia({ ids: mediaIds, limit: 10, budgetMs: 40_000, requestId });
      } catch (err) {
        log.warn("wa_after_failed", { request_id: requestId, ...errorFields(err) });
      }
    });
  }

  const aiThreads = outcome.aiThreadIds;
  if (aiThreads.length) {
    // ИИ-помощник: поставить ответ в очередь (если включён) — после ответа мосту
    after(() => enqueueAiReplies(aiThreads, requestId).catch((err) => log.warn("ai_enqueue_crashed", { request_id: requestId, ...errorFields(err) })));
  }

  log.info("wa_webhook_processed", {
    request_id: requestId,
    ok: outcome.ok,
    inserted: outcome.inserted,
    duplicates: outcome.duplicates,
    statuses: outcome.statuses,
    deferred: outcome.deferred,
    media: mediaIds.length,
  });
  return outcome.ok ? text("ok", 200) : text("retry", 500);
}
