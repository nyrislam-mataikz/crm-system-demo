import { sanitizeFilename } from "@/lib/chat/media-types";
import { cleanLine, cleanText, truncate } from "@/lib/text";
import { previewFor, type IngestChatMessage, type IngestChatStatus } from "@/lib/wazzup/normalize";
import type { BridgeMessage, BridgeStatus } from "./schema";

// Сообщение от моста WhatsApp → данные для svc_ingest_chat_message (тот же контракт с базой, что у Wazzup).

function isoOrNow(value: string | undefined, now: Date): string {
  const t = value ? Date.parse(value) : NaN;
  return Number.isNaN(t) ? now.toISOString() : new Date(t).toISOString();
}

/** Адрес файла на мосте: только http(s), без учётных данных. */
function okUrl(v: string | undefined): string | undefined {
  if (!v) return undefined;
  try {
    const u = new URL(v);
    if (u.username || u.password) return undefined;
    return u.protocol === "https:" || u.protocol === "http:" ? truncate(u.toString(), 2048) : undefined;
  } catch {
    return undefined;
  }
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

export function normalizeBridgeMessage(m: BridgeMessage, now: Date = new Date()): IngestChatMessage {
  const out: IngestChatMessage = {
    external_id: m.id,
    channel_external_id: m.channel_external_id,
    chat_type: "whatsapp",
    chat_id: m.chat_id,
    ts: isoOrNow(m.ts, now),
    is_echo: m.from_me,
    type: m.type,
    preview: "",
  };
  const body = cleanText(m.text, 10_000);
  if (body) out.body = body;
  const uri = okUrl(m.media?.url);
  if (uri) {
    out.content_uri = uri;
    const filename = sanitizeFilename(m.media?.filename);
    if (filename) out.filename = filename;
  }
  if (m.quoted_id) out.quoted_external_id = m.quoted_id;
  if (!m.from_me) {
    const name = cleanLine(m.contact_name, 120);
    out.contact = { ...(name ? { name } : {}), phone: `+${m.chat_id}` };
  }
  if (m.from_me && m.status) out.status = m.status;
  if (m.own) out.own = true;
  if (m.history) out.history = true;
  if (m.catchup) out.catchup = true;
  if (m.edited) out.is_edited = true;
  if (m.deleted) out.is_deleted = true;
  if (m.type === "geo" && m.location && Math.abs(m.location.lat) <= 90 && Math.abs(m.location.lng) <= 180) {
    out.location = { lat: Math.round(m.location.lat * 1e6) / 1e6, lng: Math.round(m.location.lng * 1e6) / 1e6 };
  }
  if (m.type === "unsupported") out.raw = capRaw(m.raw ?? { type: "unsupported" });
  out.preview = previewFor(out);
  return out;
}

export function normalizeBridgeStatus(s: BridgeStatus, now: Date = new Date()): IngestChatStatus {
  return {
    external_id: s.id,
    status: s.status,
    at: isoOrNow(s.at, now),
    ...(s.status === "failed" && s.error_code ? { error_code: s.error_code } : {}),
  };
}
