import "server-only";
import { z } from "zod";
import type { ChatStatus } from "@/lib/chat/status";
import { TRANSPORT_LABEL } from "@/lib/chat/limits";
import { parseDealNumber } from "@/lib/domain/deal-number";
import { phoneDigits, waIdToE164 } from "@/lib/domain/phone";
import { chatErrorText } from "@/lib/wa/errors";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { mapDbError, notFound } from "../errors";
import { getRequestId } from "../request";
import { createAdminClient } from "../supabase/admin";
import { createUserClient } from "../supabase/user";
import { isWaRequest } from "../wa-host";
import { sanitizeQuery } from "./deals";

// Чтение переписки — от имени пользователя (RLS: руководитель и менеджеры). Наружу — только нужные поля:
// путь к файлу в хранилище, исходная ссылка Wazzup и сырые данные браузер не получает.

export type ThreadFilter = "all" | "unread" | "awaiting" | "mine" | "unassigned";

export type ThreadDTO = {
  id: string;
  channelId: string;
  channelLabel: string;
  channelTransport: string;
  chatType: string;
  contactId: string;
  contactName: string;
  contactPhone: string | null;
  messengerName: string | null;
  contactUsername: string | null;
  dealId: string | null;
  dealNumber: number | null;
  dealStageId: string | null;
  dealStatus: "open" | "won" | "lost" | null;
  dealOwnerId: string | null;
  dealOwnerName: string | null;
  lastInboundAt: string | null;
  lastMessageAt: string;
  lastMessagePreview: string | null;
  lastMessageDirection: "in" | "out" | null;
  awaitingReplySince: string | null;
  unread: boolean;
};

const threadRow = z.object({
  id: z.uuid(),
  channel_id: z.uuid(),
  channel_label: z.string().nullable(),
  channel_transport: z.string(),
  chat_type: z.string(),
  chat_id: z.string(),
  contact_id: z.uuid(),
  contact_name: z.string(),
  contact_phone: z.string().nullable(),
  messenger_name: z.string().nullable(),
  contact_username: z.string().nullable(),
  deal_id: z.uuid().nullable(),
  deal_number: z.number().nullable(),
  deal_stage_id: z.uuid().nullable(),
  deal_status: z.enum(["open", "won", "lost"]).nullable(),
  deal_owner_id: z.uuid().nullable(),
  deal_owner_name: z.string().nullable(),
  last_inbound_at: z.string().nullable(),
  last_message_at: z.string(),
  last_message_preview: z.string().nullable(),
  last_message_direction: z.enum(["in", "out"]).nullable(),
  awaiting_reply_since: z.string().nullable(),
  unread: z.boolean(),
});

const THREAD_SELECT =
  "id, channel_id, channel_label, channel_transport, chat_type, chat_id, contact_id, contact_name, contact_phone, messenger_name, contact_username, " +
  "deal_id, deal_number, deal_stage_id, deal_status, deal_owner_id, deal_owner_name, last_inbound_at, last_message_at, last_message_preview, " +
  "last_message_direction, awaiting_reply_since, unread";

function toThread(r: z.infer<typeof threadRow>): ThreadDTO {
  return {
    id: r.id,
    channelId: r.channel_id,
    channelLabel: r.channel_label ?? TRANSPORT_LABEL[r.channel_transport] ?? r.channel_transport,
    channelTransport: r.channel_transport,
    chatType: r.chat_type,
    contactId: r.contact_id,
    contactName: r.contact_name,
    // номер именно этого чата: у объединённого клиента (мама и сын) номеров несколько — пишем и звоним тому, чей чат
    contactPhone: (r.chat_type === "whatsapp" ? waIdToE164(r.chat_id) : null) ?? r.contact_phone,
    messengerName: r.messenger_name,
    contactUsername: r.contact_username,
    dealId: r.deal_id,
    dealNumber: r.deal_number,
    dealStageId: r.deal_stage_id,
    dealStatus: r.deal_status,
    dealOwnerId: r.deal_owner_id,
    dealOwnerName: r.deal_owner_name,
    lastInboundAt: r.last_inbound_at,
    lastMessageAt: r.last_message_at,
    lastMessagePreview: r.last_message_preview,
    lastMessageDirection: r.last_message_direction,
    awaitingReplySince: r.awaiting_reply_since,
    unread: r.unread,
  };
}

const PAGE = 50;

/** Курсор страницы: время + id. Только время пропускало бы записи с той же секундой на границе страниц. */
export type Cursor = { at: string; id: string };

/** Условие «раньше курсора» для PostgREST (значение времени — в кавычках: в нём есть «:» и «.»). */
function beforeCursor(column: string, c: Cursor): string {
  return `${column}.lt."${c.at}",and(${column}.eq."${c.at}",id.lt.${c.id})`;
}

/**
 * Чаты, которые видит сотрудник. На адресе WhatsApp для менеджеров (wa.demo-crm.example) — все чаты компании (решение
 * DEMO 18.11; «прочитано» — его собственное), в CRM — по правилам доступа к сделкам (RLS).
 */
async function threadSource(user: SessionUser, count?: { count: "exact"; head: true }) {
  assertStaff(user);
  // запрос в обёртке: сам запрос Supabase — «обещание», и await выполнил бы его здесь, до отборов
  if (await isWaRequest()) {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId: await getRequestId() });
    return { q: admin.rpc("svc_wa_thread_list", { p_user: user.id }, count) };
  }
  return { q: (await createUserClient()).from("chat_thread_list").select(count ? "id" : THREAD_SELECT, count) };
}

/** База для чтения переписки: на адресе WhatsApp — без ограничений по сделкам (роль проверена), в CRM — RLS. */
async function messageDb(user: SessionUser) {
  assertStaff(user);
  if (await isWaRequest()) return createAdminClient({ actorId: user.id, actorKind: "user", requestId: await getRequestId() });
  return createUserClient();
}

export async function listThreads(
  user: SessionUser,
  opts: { filter: ThreadFilter; channelId?: string | null; q?: string | null; before?: Cursor | null },
): Promise<{ items: ThreadDTO[]; hasMore: boolean }> {
  let query = (await threadSource(user)).q.select(THREAD_SELECT);
  if (opts.filter === "unread") query = query.eq("unread", true);
  if (opts.filter === "awaiting") query = query.not("awaiting_reply_since", "is", null);
  if (opts.filter === "mine") query = query.eq("deal_owner_id", user.id);
  if (opts.filter === "unassigned") query = query.is("deal_owner_id", null).eq("deal_status", "open");
  if (opts.channelId) query = query.eq("channel_id", opts.channelId);
  if (opts.before) query = query.or(beforeCursor("last_message_at", opts.before));
  const q = sanitizeQuery(opts.q);
  if (q) {
    const pattern = `*${q.replace(/\s+/g, "*")}*`;
    const parts = [`contact_name.ilike.${pattern}`, `messenger_name.ilike.${pattern}`, `contact_username.ilike.${pattern}`];
    const digits = phoneDigits(q);
    if (digits.length >= 4) parts.push(`contact_phone.ilike.*${digits}*`);
    const num = parseDealNumber(q);
    if (num !== null) parts.push(`deal_number.eq.${num}`);
    query = query.or(parts.join(","));
  }
  const { data, error } = await query.order("last_message_at", { ascending: false }).order("id", { ascending: false }).limit(PAGE + 1);
  if (error) throw mapDbError(error);
  const rows = z.array(threadRow).parse(data ?? []).map(toThread);
  return { items: rows.slice(0, PAGE), hasMore: rows.length > PAGE };
}

export async function getThread(user: SessionUser, threadId: string): Promise<ThreadDTO> {
  const { data, error } = await (await threadSource(user)).q.select(THREAD_SELECT).eq("id", threadId).maybeSingle();
  if (error) throw mapDbError(error);
  const row = threadRow.safeParse(data);
  if (!row.success) throw notFound();
  return toThread(row.data);
}

/** Чаты клиента (у клиента может быть переписка в нескольких каналах компании). */
export async function listContactThreads(user: SessionUser, contactId: string): Promise<ThreadDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db.from("chat_thread_list").select(THREAD_SELECT).eq("contact_id", contactId).order("last_message_at", { ascending: false }).limit(10);
  if (error) throw mapDbError(error);
  return z.array(threadRow).parse(data ?? []).map(toThread);
}

/** Клиенты, которые ждут ответа дольше всех (для главной). */
export async function listAwaitingThreads(user: SessionUser, limit = 6): Promise<ThreadDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db
    .from("chat_thread_list")
    .select(THREAD_SELECT)
    .not("awaiting_reply_since", "is", null)
    .order("awaiting_reply_since", { ascending: true })
    .limit(limit);
  if (error) throw mapDbError(error);
  return z.array(threadRow).parse(data ?? []).map(toThread);
}

/**
 * Сколько чатов ждут ответа — для значка в меню. Менеджеру — чаты его сделок и неразобранные (чужие общие, которые он
 * видит, пока идёт раздача, не считаются); руководителю и цеху — все.
 */
export async function countAwaitingThreads(user: SessionUser): Promise<number> {
  // на адресе WhatsApp для менеджеров — все чаты компании, ждущие ответа
  const wa = await isWaRequest();
  let query = (await threadSource(user, { count: "exact", head: true })).q.not("awaiting_reply_since", "is", null);
  if (!wa && user.role !== "admin" && user.team !== "workshop") query = query.or(`deal_owner_id.eq.${user.id},deal_owner_id.is.null`);
  const { count, error } = await query;
  if (error) throw mapDbError(error);
  return count ?? 0;
}

// ── Сообщения ──

export type MessageDTO = {
  id: string;
  direction: "in" | "out";
  /** customer — клиент; crm — из CRM; app_echo — сотрудник ответил с телефона (или из Wazzup); ai — ИИ-помощник. */
  origin: "customer" | "crm" | "app_echo" | "system" | "ai";
  type: string;
  /** Текст сейчас (после правки в мессенджере — новый). */
  body: string | null;
  /** Исходный текст, если клиент или сотрудник его правил. */
  editedFrom: string | null;
  deleted: boolean;
  at: string;
  updatedAt: string;
  status: ChatStatus | null;
  errorText: string | null;
  senderName: string | null;
  externalId: string | null;
  quotedExternalId: string | null;
  /** Копия другого сообщения (эхо пришло раньше подтверждения): не показывать. */
  duplicateOf: string | null;
  media: { status: string; mime: string | null; size: number | null; filename: string | null } | null;
  location: { lat: number; lng: number } | null;
  /** Расшифровка голосового (делает ИИ-помощник); «» — речи не разобрать. */
  transcript: string | null;
};

const messageRow = z.object({
  id: z.uuid(),
  direction: z.enum(["in", "out"]),
  origin: z.enum(["customer", "crm", "app_echo", "system", "ai"]),
  type: z.string(),
  body: z.string().nullable(),
  edited_body: z.string().nullable(),
  deleted_at: z.string().nullable(),
  msg_timestamp: z.string(),
  updated_at: z.string(),
  status: z.enum(["pending", "accepted", "sent", "delivered", "read", "failed", "unknown"]).nullable(),
  error_code: z.string().nullable(),
  author_name: z.string().nullable(),
  external_id: z.string().nullable(),
  quoted_external_id: z.string().nullable(),
  duplicate_of: z.uuid().nullable(),
  media_status: z.string(),
  media_mime: z.string().nullable(),
  media_size: z.number().nullable(),
  media_filename: z.string().nullable(),
  loc_lat: z.number().nullable(),
  loc_lng: z.number().nullable(),
  transcript: z.string().nullable(),
  sender: z.object({ full_name: z.string() }).nullable(),
});

const MESSAGE_SELECT =
  "id, direction, origin, type, body, edited_body, deleted_at, msg_timestamp, updated_at, status, error_code, author_name, external_id, " +
  "quoted_external_id, duplicate_of, media_status, media_mime, media_size, media_filename, loc_lat, loc_lng, transcript, " +
  "sender:profiles!chat_messages_sender_id_fkey(full_name)";

function toMessage(r: z.infer<typeof messageRow>): MessageDTO {
  return {
    id: r.id,
    direction: r.direction,
    origin: r.origin,
    type: r.type,
    body: r.edited_body ?? r.body,
    editedFrom: r.edited_body !== null ? r.body : null,
    deleted: r.deleted_at !== null,
    at: r.msg_timestamp,
    updatedAt: r.updated_at,
    status: r.status,
    errorText: r.status === "failed" ? chatErrorText(r.error_code) : null,
    senderName: r.sender?.full_name ?? r.author_name,
    externalId: r.external_id,
    quotedExternalId: r.quoted_external_id,
    duplicateOf: r.duplicate_of,
    media: r.media_status !== "none" ? { status: r.media_status, mime: r.media_mime, size: r.media_size, filename: r.media_filename } : null,
    location: r.loc_lat !== null && r.loc_lng !== null ? { lat: r.loc_lat, lng: r.loc_lng } : null,
    transcript: r.transcript,
  };
}

/**
 * Сообщения чата. Без курсоров — последние 50; before — более ранние; since — изменённые после момента
 * (новые сообщения, статусы доставки, скачанные файлы, ставшие копиями) для опроса раз в несколько секунд.
 */
export async function listMessages(
  user: SessionUser,
  threadId: string,
  opts: { before?: Cursor | null; since?: string | null } = {},
): Promise<{ items: MessageDTO[]; hasMore: boolean }> {
  const db = await messageDb(user);
  let query = db.from("chat_messages").select(MESSAGE_SELECT).eq("thread_id", threadId);
  if (opts.since) {
    // запас 5 с: транзакция, начавшаяся до прошлого опроса, могла зафиксироваться позже
    const since = new Date(Date.parse(opts.since) - 5000).toISOString();
    const { data, error } = await query.gt("updated_at", since).order("updated_at", { ascending: true }).limit(200);
    if (error) throw mapDbError(error);
    return { items: z.array(messageRow).parse(data ?? []).map(toMessage), hasMore: false };
  }
  query = query.is("duplicate_of", null);
  if (opts.before) query = query.or(beforeCursor("msg_timestamp", opts.before));
  const { data, error } = await query.order("msg_timestamp", { ascending: false }).order("id", { ascending: false }).limit(PAGE + 1);
  if (error) throw mapDbError(error);
  const rows = z.array(messageRow).parse(data ?? []).map(toMessage);
  return { items: rows.slice(0, PAGE).reverse(), hasMore: rows.length > PAGE };
}

/** Файл сообщения для выдачи по подписанной ссылке (путь в хранилище наружу не уходит). */
export async function getMessageMedia(
  user: SessionUser,
  messageId: string,
): Promise<{ path: string; mime: string | null; filename: string | null; size: number | null } | null> {
  const db = await messageDb(user);
  const { data, error } = await db
    .from("chat_messages")
    .select("id, media_status, storage_path, media_mime, media_filename, media_size")
    .eq("id", messageId)
    .maybeSingle();
  if (error) throw mapDbError(error);
  const r = z
    .object({
      id: z.uuid(),
      media_status: z.string(),
      storage_path: z.string().nullable(),
      media_mime: z.string().nullable(),
      media_filename: z.string().nullable(),
      media_size: z.number().nullable(),
    })
    .safeParse(data);
  if (!r.success) throw notFound();
  if (r.data.media_status !== "stored" || !r.data.storage_path) return null;
  return { path: r.data.storage_path, mime: r.data.media_mime, filename: r.data.media_filename, size: r.data.media_size };
}

// ── Каналы ──

export type ChannelDTO = {
  id: string;
  label: string;
  /** wazzup — через Wazzup; baileys — WhatsApp напрямую (мост на сервере). */
  provider: "wazzup" | "baileys";
  transport: string;
  plainId: string | null;
  state: string;
  enabled: boolean;
  isDefault: boolean;
};

export type ChannelAdminDTO = ChannelDTO & { version: number; lastSyncedAt: string | null };

const channelRow = z.object({
  id: z.uuid(),
  label: z.string().nullable(),
  provider: z.enum(["wazzup", "baileys"]),
  transport: z.string(),
  plain_id: z.string().nullable(),
  state: z.string(),
  enabled: z.boolean(),
  is_default_outbound: z.boolean(),
  version: z.number().int(),
  last_synced_at: z.string().nullable(),
});

function toChannel(c: z.infer<typeof channelRow>): ChannelAdminDTO {
  return {
    id: c.id,
    label: c.label ?? TRANSPORT_LABEL[c.transport] ?? c.transport,
    provider: c.provider,
    transport: c.transport,
    plainId: c.plain_id,
    state: c.state,
    enabled: c.enabled,
    isDefault: c.is_default_outbound,
    version: c.version,
    lastSyncedAt: c.last_synced_at,
  };
}

async function loadChannels(): Promise<ChannelAdminDTO[]> {
  const db = await createUserClient();
  const { data, error } = await db
    .from("chat_channels")
    .select("id, label, provider, transport, plain_id, state, enabled, is_default_outbound, version, last_synced_at")
    .order("created_at");
  if (error) throw mapDbError(error);
  return z.array(channelRow).parse(data ?? []).map(toChannel);
}

/** Каналы, которые знает CRM (кроме удалённых). */
export async function listChannels(user: SessionUser): Promise<ChannelDTO[]> {
  assertStaff(user);
  return (await loadChannels())
    .filter((c) => c.state !== "removed")
    .map((c) => ({ id: c.id, label: c.label, provider: c.provider, transport: c.transport, plainId: c.plainId, state: c.state, enabled: c.enabled, isDefault: c.isDefault }));
}

export async function listChannelsAdmin(user: SessionUser): Promise<ChannelAdminDTO[]> {
  if (user.role !== "admin" || user.aal !== "aal2") throw notFound();
  return loadChannels();
}

export type WebhookFailureDTO = {
  id: number;
  kind: string;
  reason: string;
  errorCode: string | null;
  attempts: number;
  firstSeenAt: string;
  lastSeenAt: string;
  summary: string;
};

/** Очередь сбоев: без содержимого сообщений (там персональные данные) — только что это и почему. */
export async function listWebhookFailures(user: SessionUser, requestId: string): Promise<WebhookFailureDTO[]> {
  if (user.role !== "admin" || user.aal !== "aal2") throw notFound();
  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
  const { data, error } = await admin
    .from("chat_webhook_failures")
    .select("id, kind, reason, error_code, attempts, first_seen_at, last_seen_at, payload")
    .is("resolved_at", null)
    .order("last_seen_at", { ascending: false })
    .limit(100);
  if (error) throw mapDbError(error);
  return z
    .array(
      z.object({
        id: z.number(),
        kind: z.string(),
        reason: z.string(),
        error_code: z.string().nullable(),
        attempts: z.number(),
        first_seen_at: z.string(),
        last_seen_at: z.string(),
        payload: z.unknown(),
      }),
    )
    .parse(data ?? [])
    .map((f) => {
      const p = f.payload as { type?: unknown; chatType?: unknown } | unknown[] | null;
      let summary = "";
      if (Array.isArray(p)) summary = `статусов: ${p.length}`;
      else if (p && typeof p === "object" && typeof p.chatType === "string") summary = `${p.chatType}${typeof p.type === "string" ? `, ${p.type}` : ""}`.slice(0, 60);
      return {
        id: f.id,
        kind: f.kind,
        reason: f.reason,
        errorCode: f.error_code,
        attempts: f.attempts,
        firstSeenAt: f.first_seen_at,
        lastSeenAt: f.last_seen_at,
        summary,
      };
    });
}
