import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { stableStringify } from "@/lib/text";
import { normalizeBridgeMessage, normalizeBridgeStatus } from "@/lib/wa/normalize";
import { bridgeMessageSchema, bridgeStatusSchema } from "@/lib/wa/schema";
import { normalizeWazzupMessage, normalizeWazzupStatus, type IngestChatMessage, type IngestChatStatus } from "@/lib/wazzup/normalize";
import { channelUpdateSchema, UUID_RE, wazzupMessageSchema, wazzupStatusSchema } from "@/lib/wazzup/schema";
import { errorFields, log } from "../log";
import type { AdminClient } from "../supabase/admin";

// Обработка вебхука Wazzup и событий моста WhatsApp (общая часть). Сообщения принимаются в базу ДО ответа (одна транзакция на сообщение), по порядку.
// Ошибка базы → ответ 500 (если Wazzup повторит — дубли отсекутся по messageId) + запись в очередь сбоев.
// То, что повтор не исправит (канал не знаком CRM, непонятный формат), уходит в очередь сбоев с ответом 200 —
// руководитель видит её в разделе «Wazzup» и может повторить обработку, когда причина устранена.

export type WebhookKind = "messages" | "statuses" | "channelsUpdates" | "wa_messages" | "wa_statuses";

export type MessageParser = (raw: unknown) => IngestChatMessage | null;
export type StatusParser = (raw: unknown) => IngestChatStatus | null;

export type BatchOutcome = {
  /** false — была ошибка, которую может исправить повтор (ответить 500). */
  ok: boolean;
  /** Новые сообщения с файлами — скачать после ответа. */
  mediaMessageIds: string[];
  inserted: number;
  duplicates: number;
  statuses: number;
  /** Сколько частей ушло в очередь сбоев без повтора. */
  deferred: number;
  /** Сообщений и событий от каналов, которых нет в CRM (повод обновить список каналов). */
  unknownChannels: number;
  /** Чаты WhatsApp с новыми сообщениями клиента (не история, не эхо) — для ИИ-помощника. */
  aiThreadIds: string[];
};

export function emptyOutcome(): BatchOutcome {
  return { ok: true, mediaMessageIds: [], inserted: 0, duplicates: 0, statuses: 0, deferred: 0, unknownChannels: 0, aiThreadIds: [] };
}

export function mergeOutcomes(a: BatchOutcome, b: BatchOutcome): BatchOutcome {
  return {
    ok: a.ok && b.ok,
    mediaMessageIds: [...a.mediaMessageIds, ...b.mediaMessageIds],
    inserted: a.inserted + b.inserted,
    duplicates: a.duplicates + b.duplicates,
    statuses: a.statuses + b.statuses,
    deferred: a.deferred + b.deferred,
    unknownChannels: a.unknownChannels + b.unknownChannels,
    aiThreadIds: [...a.aiThreadIds, ...b.aiThreadIds],
  };
}

type FailureReason = "processing_error" | "unknown_channel" | "schema_invalid";

// Ключ записи в очереди сбоев. Ключи объектов — по алфавиту: при повторе из очереди данные приходят из jsonb
// в другом порядке, и без сортировки та же запись не нашлась бы (дубль в очереди).
function itemSha(kind: WebhookKind, payload: unknown): string {
  return createHash("sha256").update(kind).update("\n").update(stableStringify(payload)).digest("hex");
}

const UUID = z.string().regex(UUID_RE);

async function recordFailure(
  admin: AdminClient,
  e: { kind: WebhookKind; channelId?: unknown; payload: unknown; reason: FailureReason; code?: string },
): Promise<void> {
  const payload = e.payload ?? {};
  const json = JSON.stringify(payload);
  // слишком большой пакет храним без содержимого — главное, что сбой виден
  const stored = json.length > 200_000 ? { truncated: true, size: json.length } : payload;
  const channel = UUID.safeParse(e.channelId);
  const { error } = await admin.rpc("svc_record_chat_webhook_failure", {
    p_sha: itemSha(e.kind, payload),
    p_kind: e.kind,
    p_channel_external_id: channel.success ? channel.data.toLowerCase() : null,
    p_payload: stored,
    p_reason: e.reason,
    p_error_code: e.code ?? null,
  });
  if (error) log.error("chat_dlq_write_failed", { kind: e.kind, reason: e.reason, ...errorFields(error) });
}

async function autoresolve(admin: AdminClient, shas: string[], requestId: string): Promise<void> {
  if (!shas.length) return;
  const { error } = await admin.rpc("svc_autoresolve_chat_webhook_failures", { p_shas: shas });
  if (error) log.warn("chat_dlq_autoresolve_failed", { request_id: requestId, ...errorFields(error) });
}

const ingestResult = z.object({
  status: z.enum(["inserted", "duplicate", "edited", "deleted", "adopted", "ignored", "unknown_channel"]),
  message_id: z.uuid().optional(),
  thread_id: z.uuid().optional(),
  media_pending: z.boolean().optional(),
});

function pgCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code.slice(0, 64) : undefined;
}

export const parseWazzupMessage: MessageParser = (raw) => {
  const parsed = wazzupMessageSchema.safeParse(raw);
  return parsed.success ? normalizeWazzupMessage(parsed.data) : null;
};
export const parseWazzupStatus: StatusParser = (raw) => {
  const parsed = wazzupStatusSchema.safeParse(raw);
  return parsed.success ? normalizeWazzupStatus(parsed.data) : null;
};
/** События моста WhatsApp: в каждом сообщении уже есть channel_external_id (маршрут добавляет его из пакета). */
export const parseBridgeMessage: MessageParser = (raw) => {
  const parsed = bridgeMessageSchema.safeParse(raw);
  return parsed.success ? normalizeBridgeMessage(parsed.data) : null;
};
export const parseBridgeStatus: StatusParser = (raw) => {
  const parsed = bridgeStatusSchema.safeParse(raw);
  return parsed.success ? normalizeBridgeStatus(parsed.data) : null;
};

function channelIdOf(raw: unknown): unknown {
  const r = raw as { channelId?: unknown; channel_external_id?: unknown } | null;
  return r?.channelId ?? r?.channel_external_id;
}

/** Сообщения: каждое — отдельно (одно «кривое» не мешает остальным) и по порядку. */
export async function processMessages(
  admin: AdminClient,
  items: unknown[],
  requestId: string,
  parse: MessageParser = parseWazzupMessage,
  kind: WebhookKind = "messages",
): Promise<BatchOutcome> {
  const out = emptyOutcome();
  // ключи успешно обработанных: если раньше они упали и попали в очередь — снимем их оттуда
  const done: string[] = [];

  for (const raw of items) {
    const ingest = parse(raw);
    if (!ingest) {
      await recordFailure(admin, { kind, channelId: channelIdOf(raw), payload: raw, reason: "schema_invalid" });
      log.warn("chat_message_invalid", { request_id: requestId });
      out.deferred += 1;
      continue;
    }
    try {
      const { data, error } = await admin.rpc("svc_ingest_chat_message", { p_msg: ingest });
      if (error) throw error;
      const r = ingestResult.parse(data);
      if (r.status === "unknown_channel") {
        await recordFailure(admin, { kind, channelId: ingest.channel_external_id, payload: raw, reason: "unknown_channel" });
        out.deferred += 1;
        out.unknownChannels += 1;
        continue;
      }
      if (r.status === "inserted") {
        out.inserted += 1;
        if (r.media_pending && r.message_id) out.mediaMessageIds.push(r.message_id);
        if (r.thread_id && ingest.chat_type === "whatsapp" && !ingest.is_echo && !ingest.history && !ingest.catchup) out.aiThreadIds.push(r.thread_id);
      } else if (r.status !== "ignored") {
        out.duplicates += 1;
      }
      done.push(itemSha(kind, raw));
    } catch (err) {
      out.ok = false;
      await recordFailure(admin, { kind, channelId: ingest.channel_external_id, payload: raw, reason: "processing_error", code: pgCode(err) });
      log.error("chat_ingest_failed", { request_id: requestId, ...errorFields(err) });
    }
  }
  await autoresolve(admin, done, requestId);
  return out;
}

/** Статусы доставки — одной транзакцией. Статус «правка» и непонятные — пропускаем. */
export async function processStatuses(
  admin: AdminClient,
  items: unknown[],
  requestId: string,
  parse: StatusParser = parseWazzupStatus,
  kind: WebhookKind = "statuses",
): Promise<BatchOutcome> {
  const out = emptyOutcome();
  const statuses: IngestChatStatus[] = [];
  for (const raw of items) {
    const n = parse(raw);
    if (n) statuses.push(n);
  }
  if (!statuses.length) return out;
  try {
    const { data, error } = await admin.rpc("svc_apply_chat_statuses", { p_items: statuses });
    if (error) throw error;
    out.statuses = typeof data === "number" ? data : 0;
    await autoresolve(admin, [itemSha(kind, items)], requestId);
  } catch (err) {
    out.ok = false;
    await recordFailure(admin, { kind, payload: items, reason: "processing_error", code: pgCode(err) });
    log.error("chat_statuses_failed", { request_id: requestId, ...errorFields(err) });
  }
  return out;
}

/** Состояние каналов (номер отвалился, нужен QR, не оплачен…). Неизвестный канал — повод обновить список. */
export async function processChannelUpdates(admin: AdminClient, items: unknown[], requestId: string): Promise<BatchOutcome> {
  const out = emptyOutcome();
  for (const raw of items) {
    const u = channelUpdateSchema.safeParse(raw);
    if (!u.success) continue;
    const { data, error } = await admin.rpc("svc_set_chat_channel_state", { p_external_id: u.data.channelId, p_state: u.data.state.toLowerCase() });
    if (error) {
      out.ok = false;
      log.error("chat_channel_state_failed", { request_id: requestId, ...errorFields(error) });
      continue;
    }
    if (data === 0) out.unknownChannels += 1;
    else log.info("chat_channel_state", { request_id: requestId, state: u.data.state.toLowerCase() });
  }
  return out;
}

/** Повтор записи из очереди сбоев (руководитель нажал «Повторить» или каналы обновились). */
export async function replayItem(admin: AdminClient, kind: string, payload: unknown, requestId: string): Promise<BatchOutcome> {
  if (kind === "messages") return processMessages(admin, [payload], requestId);
  if (kind === "statuses" && Array.isArray(payload)) return processStatuses(admin, payload, requestId);
  if (kind === "wa_messages") return processMessages(admin, [payload], requestId, parseBridgeMessage, "wa_messages");
  if (kind === "wa_statuses" && Array.isArray(payload)) return processStatuses(admin, payload, requestId, parseBridgeStatus, "wa_statuses");
  return { ...emptyOutcome(), deferred: 1 };
}
