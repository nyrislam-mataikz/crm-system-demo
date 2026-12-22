import { sanitizeFilename } from "@/lib/chat/media-types";
import { normalizePhone } from "@/lib/domain/phone";
import { cleanLine, cleanText, truncate } from "@/lib/text";
import { UUID_RE, type WazzupMessage, type WazzupStatus } from "./schema";

// Сообщение из вебхука Wazzup → данные для svc_ingest_chat_message (единый контракт с базой).
// Здесь же — очистка: управляющие символы, длины, неверные идентификаторы отбрасываются.

export const CHAT_TYPES = ["whatsapp", "telegram", "instagram", "vk", "avito", "viber", "max"] as const;
export type ChatType = (typeof CHAT_TYPES)[number];

export type ChatMessageType =
  | "text"
  | "image"
  | "audio"
  | "video"
  | "document"
  | "vcard"
  | "geo"
  | "missing_call"
  | "template"
  | "system"
  | "unsupported"
  | "unknown";

export type IngestChatMessage = {
  external_id: string;
  channel_external_id: string;
  chat_type: string;
  chat_id: string;
  ts: string;
  is_echo: boolean;
  /** Отправлено из окна чатов Wazzup (не из CRM и не с телефона). */
  sent_from_app?: boolean;
  /** Эхо сообщения, отправленного из CRM через мост WhatsApp. */
  own?: boolean;
  /** Из истории переписки при подключении WhatsApp: без новых заявок и «непрочитано». */
  history?: boolean;
  /** Дослано WhatsApp при подключении: могло уже прийти через Wazzup — сверить, нет ли такого же. */
  catchup?: boolean;
  type: ChatMessageType;
  preview: string;
  body?: string;
  content_uri?: string;
  filename?: string;
  quoted_external_id?: string;
  author_id?: string;
  author_name?: string;
  contact?: { name?: string; username?: string; phone?: string };
  status?: "sent" | "delivered" | "read" | "error";
  error?: { code?: string; text?: string };
  is_edited?: boolean;
  is_deleted?: boolean;
  location?: { lat: number; lng: number };
  raw?: unknown;
};

export type IngestChatStatus = {
  external_id: string;
  status: "sent" | "delivered" | "read" | "failed";
  at: string;
  error_code?: string;
  error_text?: string;
};

const TYPES: Record<string, ChatMessageType> = {
  text: "text",
  image: "image",
  audio: "audio",
  video: "video",
  document: "document",
  vcard: "vcard",
  geo: "geo",
  missing_call: "missing_call",
  wapi_template: "template",
  system: "system",
  unsupported: "unsupported",
};

function isoOrNow(value: string | undefined, now: Date): string {
  const t = value ? Date.parse(value) : NaN;
  return Number.isNaN(t) ? now.toISOString() : new Date(t).toISOString();
}

function okHttpUrl(v: string | undefined): string | undefined {
  if (!v) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? truncate(u.toString(), 2048) : undefined;
  } catch {
    return undefined;
  }
}

function filenameFromUri(uri: string | undefined): string | undefined {
  if (!uri) return undefined;
  try {
    return sanitizeFilename(new URL(uri).searchParams.get("filename")) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Координаты из текста геолокации: «42.34, 69.59», ссылки Google Карт (q=…, @…) и 2ГИС. */
export function parseCoordinates(text: string | undefined): { lat: number; lng: number } | undefined {
  if (!text) return undefined;
  const m = /(-?\d{1,2}\.\d{3,})\s*[,;\s]\s*(-?\d{1,3}\.\d{3,})/.exec(text);
  if (!m) return undefined;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return undefined;
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}

function capRaw(value: unknown): unknown {
  try {
    const json = JSON.stringify(value);
    if (json && json.length <= 16_000) return value;
  } catch {
    // не сериализуется — не храним
  }
  return { truncated: true };
}

export function previewFor(m: Pick<IngestChatMessage, "type" | "body" | "filename">): string {
  const withText = (label: string) => (m.body ? `${label} · ${m.body}` : label);
  let p: string;
  switch (m.type) {
    case "text":
    case "template":
      p = m.body ?? "Сообщение";
      break;
    case "image":
      p = withText(m.filename?.endsWith(".was") || m.filename === "sticker.webp" ? "Стикер" : "📷 Фото");
      break;
    case "video":
      p = withText("🎬 Видео");
      break;
    case "audio":
      p = "🎤 Голосовое сообщение";
      break;
    case "document":
      p = withText(`📄 ${m.filename ?? "Документ"}`);
      break;
    case "vcard":
      p = "👤 Контакт";
      break;
    case "geo":
      p = "📍 Геолокация";
      break;
    case "missing_call":
      p = "📞 Пропущенный звонок в WhatsApp";
      break;
    case "system":
      p = m.body ?? "Системное сообщение";
      break;
    default:
      p = "Сообщение не поддерживается";
  }
  return truncate(p.replace(/\s+/g, " "), 200);
}

/** Сообщение Wazzup. null — непонятно, от кого (например, WhatsApp-чат не номером). */
export function normalizeWazzupMessage(m: WazzupMessage, now: Date = new Date()): IngestChatMessage | null {
  const chatType = m.chatType.toLowerCase();
  const chatId = m.chatId.trim();
  if (!chatId) return null;
  if ((chatType === "whatsapp" || chatType === "viber") && !/^\d{6,20}$/.test(chatId)) return null;

  const type = TYPES[m.type] ?? "unknown";
  const contentUri = okHttpUrl(m.contentUri);
  const out: IngestChatMessage = {
    external_id: m.messageId,
    channel_external_id: m.channelId,
    chat_type: chatType,
    chat_id: chatId,
    ts: isoOrNow(m.dateTime, now),
    is_echo: m.isEcho === true,
    type,
    preview: "",
  };

  const body = cleanText(m.text, 10000);
  if (body) out.body = body;
  if (contentUri) {
    out.content_uri = contentUri;
    const filename = filenameFromUri(contentUri);
    if (filename) out.filename = filename;
  }
  if (m.quotedMessage?.messageId) out.quoted_external_id = m.quotedMessage.messageId;
  if (m.authorId && UUID_RE.test(m.authorId)) out.author_id = m.authorId.toLowerCase();
  const authorName = cleanLine(m.authorName, 150);
  if (authorName) out.author_name = authorName;

  const name = cleanLine(m.contact?.name, 120);
  const username = cleanLine(m.contact?.username?.replace(/^@/, ""), 100);
  const phone = m.contact?.phone ? normalizePhone(m.contact.phone.startsWith("+") ? m.contact.phone : `+${m.contact.phone}`) : null;
  if (name || username || phone) out.contact = { ...(name ? { name } : {}), ...(username ? { username } : {}), ...(phone ? { phone } : {}) };

  if (out.is_echo && (m.status === "sent" || m.status === "delivered" || m.status === "read" || m.status === "error")) out.status = m.status;
  if (m.error) {
    const code = cleanLine(m.error.error, 64);
    const text = cleanLine(m.error.description, 300);
    out.error = { ...(code ? { code } : {}), ...(text ? { text } : {}) };
  }
  if (out.is_echo && m.sentFromApp) out.sent_from_app = true;
  if (m.isEdited) out.is_edited = true;
  if (m.isDeleted) out.is_deleted = true;
  if (type === "geo") {
    const loc = parseCoordinates(m.text);
    if (loc) out.location = loc;
  }
  if (type === "unknown" || type === "unsupported") out.raw = capRaw(m);

  out.preview = previewFor(out);
  return out;
}

const STATUSES: Record<string, IngestChatStatus["status"]> = { sent: "sent", delivered: "delivered", read: "read", error: "failed" };

/** Статус доставки; null — статус, который мы не отслеживаем (edited, inbound). */
export function normalizeWazzupStatus(s: WazzupStatus, now: Date = new Date()): IngestChatStatus | null {
  const status = STATUSES[s.status];
  if (!status) return null;
  const code = cleanLine(s.error?.error, 64);
  const text = cleanLine(s.error?.description, 300);
  return {
    external_id: s.messageId,
    status,
    at: isoOrNow(s.timestamp, now),
    ...(status === "failed" && code ? { error_code: code } : {}),
    ...(status === "failed" && text ? { error_text: text } : {}),
  };
}
