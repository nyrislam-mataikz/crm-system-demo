import type { proto, WAMessage } from "@whiskeysockets/baileys";
import { isLidJid, isPrivateJid, lidUser, msgUuid, phoneFromJid } from "./ids.ts";

// Сообщение WhatsApp (как его отдаёт Baileys) → событие для CRM. Чистые функции без сети и состояния:
// их проверяют автотесты. Что здесь решается: от кого чат (номер), вид сообщения, текст, файл, цитата,
// геолокация, правка и удаление, статус доставки у исходящих.

export type BridgeMessageType = "text" | "image" | "audio" | "video" | "document" | "vcard" | "geo" | "missing_call" | "unsupported";

export type BridgeMedia = { url: string; mime?: string; filename?: string; size?: number };

export type BridgeMessage = {
  id: string;
  chat_id: string;
  ts: string;
  from_me: boolean;
  /** Отправлено из CRM через этот мост (эхо своего же сообщения). */
  own?: boolean;
  /** Из истории переписки при подключении: без новых заявок и «непрочитано». */
  history?: boolean;
  /** Дослано при подключении (пока устройство было не в сети). */
  catchup?: boolean;
  type: BridgeMessageType;
  text?: string;
  media?: BridgeMedia;
  quoted_id?: string;
  contact_name?: string;
  status?: "sent" | "delivered" | "read" | "error";
  edited?: boolean;
  deleted?: boolean;
  location?: { lat: number; lng: number };
  raw?: unknown;
};

export type MapResult = { kind: "message"; message: BridgeMessage } | { kind: "skip"; reason: string } | { kind: "unresolved_lid"; lid: string };

export type MapOptions = {
  /** Номер по lid (анонимному id) — из накопленных соответствий. */
  resolveLid: (lid: string) => string | null;
  /** Адрес, по которому CRM заберёт файл этого сообщения. */
  mediaUrl: (uuid: string) => string;
  /** Сообщение отправлено из CRM через этот мост. */
  isOwn: (waId: string) => boolean;
  history?: boolean;
  now?: Date;
};

const WRAPPERS = ["ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension", "documentWithCaptionMessage", "editedMessage"] as const;

/** Снимает обёртки (исчезающие, «посмотреть один раз», документ с подписью, правка). */
export function unwrap(content: proto.IMessage | null | undefined): proto.IMessage | undefined {
  let cur = content ?? undefined;
  for (let i = 0; i < 5 && cur; i++) {
    let inner: proto.IMessage | null | undefined;
    for (const w of WRAPPERS) {
      const wrapped = cur[w] as { message?: proto.IMessage | null } | null | undefined;
      if (wrapped?.message) {
        inner = wrapped.message;
        break;
      }
    }
    if (!inner) break;
    cur = inner;
  }
  return cur;
}

export function contentType(content: proto.IMessage | undefined): string | undefined {
  if (!content) return undefined;
  return Object.keys(content).find((k) => (k === "conversation" || k.includes("Message")) && k !== "senderKeyDistributionMessage" && k !== "messageContextInfo");
}

type LongLike = { low: number; high: number; unsigned?: boolean; toNumber?: () => number };

export function toNum(v: number | LongLike | string | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") return /^\d+$/.test(v) ? Number(v) : null;
  if (typeof v.toNumber === "function") return v.toNumber();
  return v.high * 4294967296 + (v.low >>> 0);
}

/** WebMessageInfo.Status: 0 ERROR, 1 PENDING, 2 SERVER_ACK, 3 DELIVERY_ACK, 4 READ, 5 PLAYED. */
export function statusOf(code: number | null | undefined): BridgeMessage["status"] | undefined {
  switch (code) {
    case 0:
      return "error";
    case 2:
      return "sent";
    case 3:
      return "delivered";
    case 4:
    case 5:
      return "read";
    default:
      return undefined;
  }
}

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/amr": "amr",
  "application/pdf": "pdf",
};

export function baseMime(mimetype: string | null | undefined): string | undefined {
  const m = (mimetype ?? "").split(";")[0]!.trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(m) ? m : undefined;
}

function fileName(stem: string, mime: string | undefined): string {
  return `${stem}.${(mime && EXT[mime]) ?? "bin"}`;
}

/** Файл из сообщения — имя и тип; сами байты CRM забирает по адресу позже. */
export function mediaOf(type: string, inner: proto.IMessage): Omit<BridgeMedia, "url"> | null {
  switch (type) {
    case "imageMessage": {
      const m = inner.imageMessage!;
      const mime = baseMime(m.mimetype) ?? "image/jpeg";
      return { mime, filename: fileName("photo", mime), size: toNum(m.fileLength) ?? undefined };
    }
    case "stickerMessage": {
      const m = inner.stickerMessage!;
      const mime = baseMime(m.mimetype) ?? "image/webp";
      return { mime, filename: "sticker.webp", size: toNum(m.fileLength) ?? undefined };
    }
    case "videoMessage": {
      const m = inner.videoMessage!;
      const mime = baseMime(m.mimetype) ?? "video/mp4";
      return { mime, filename: fileName("video", mime), size: toNum(m.fileLength) ?? undefined };
    }
    case "audioMessage": {
      const m = inner.audioMessage!;
      const mime = baseMime(m.mimetype) ?? "audio/ogg";
      return { mime, filename: m.ptt ? "voice.ogg" : fileName("audio", mime), size: toNum(m.fileLength) ?? undefined };
    }
    case "documentMessage": {
      const m = inner.documentMessage!;
      const mime = baseMime(m.mimetype) ?? "application/octet-stream";
      const name = (m.fileName ?? "").trim();
      return { mime, filename: name ? name.slice(0, 200) : fileName("document", mime), size: toNum(m.fileLength) ?? undefined };
    }
    default:
      return null;
  }
}

function textOf(type: string, inner: proto.IMessage): string | undefined {
  switch (type) {
    case "conversation":
      return inner.conversation ?? undefined;
    case "extendedTextMessage":
      return inner.extendedTextMessage?.text ?? undefined;
    case "imageMessage":
      return inner.imageMessage?.caption ?? undefined;
    case "videoMessage":
      return inner.videoMessage?.caption ?? undefined;
    case "documentMessage":
      return inner.documentMessage?.caption ?? undefined;
    default:
      return undefined;
  }
}

function contextOf(type: string, inner: proto.IMessage): proto.IContextInfo | null | undefined {
  const part = inner[type as keyof proto.IMessage] as { contextInfo?: proto.IContextInfo | null } | null | undefined;
  return part && typeof part === "object" ? part.contextInfo : undefined;
}

/** vCard-файл из сообщения-контакта (один или несколько). */
export function vcardOf(inner: proto.IMessage): { name: string; vcard: string } | null {
  if (inner.contactMessage?.vcard) {
    return { name: (inner.contactMessage.displayName ?? "Контакт").trim() || "Контакт", vcard: inner.contactMessage.vcard };
  }
  const arr = inner.contactsArrayMessage;
  if (arr?.contacts?.length) {
    const cards = arr.contacts.map((c) => c.vcard ?? "").filter(Boolean);
    if (!cards.length) return null;
    return { name: (arr.displayName ?? "Контакты").trim() || "Контакты", vcard: cards.join("\n") };
  }
  return null;
}

const CALL_MISSED_VOICE = 40;
const CALL_MISSED_VIDEO = 41;

/** От кого чат: номер цифрами. */
export function chatOf(msg: WAMessage, resolveLid: (lid: string) => string | null): { phone: string } | { skip: string } | { lid: string } {
  const jid = msg.key.remoteJid;
  if (!isPrivateJid(jid)) return { skip: "not_private" };
  const phone = phoneFromJid(jid);
  if (phone) return { phone };
  if (isLidJid(jid)) {
    const lid = lidUser(jid)!;
    // Baileys 7: номер собеседника для чата по lid — в remoteJidAlt
    const pn = phoneFromJid(msg.key.remoteJidAlt) ?? resolveLid(lid);
    return pn ? { phone: pn } : { lid };
  }
  return { skip: "bad_jid" };
}

export function mapMessage(msg: WAMessage, o: MapOptions): MapResult {
  const waId = msg.key.id;
  if (!waId) return { kind: "skip", reason: "no_id" };
  const who = chatOf(msg, o.resolveLid);
  if ("skip" in who) return { kind: "skip", reason: who.skip };
  if ("lid" in who) return { kind: "unresolved_lid", lid: who.lid };

  const fromMe = msg.key.fromMe === true;
  const seconds = toNum(msg.messageTimestamp as number | LongLike | null | undefined);
  const ts = seconds && seconds > 0 ? new Date(seconds * 1000).toISOString() : (o.now ?? new Date()).toISOString();
  const base: BridgeMessage = { id: msgUuid(waId), chat_id: who.phone, ts, from_me: fromMe, type: "text" };
  if (fromMe && o.isOwn(waId)) base.own = true;
  if (o.history) base.history = true;
  if (!fromMe && msg.pushName) base.contact_name = msg.pushName.slice(0, 120);
  if (fromMe) {
    const st = statusOf(typeof msg.status === "number" ? msg.status : null);
    if (st) base.status = st;
  }

  const stub = msg.messageStubType ?? 0;
  if (stub === CALL_MISSED_VOICE || stub === CALL_MISSED_VIDEO) return { kind: "message", message: { ...base, type: "missing_call" } };

  const inner = unwrap(msg.message);
  const type = contentType(inner);
  if (!inner || !type) return { kind: "skip", reason: stub ? `stub_${stub}` : "empty" };

  // служебные: удаление и правка уже принятых сообщений
  if (type === "protocolMessage") {
    const p = inner.protocolMessage!;
    const targetId = p.key?.id;
    if (!targetId) return { kind: "skip", reason: "protocol_no_key" };
    if (p.type === 0) return { kind: "message", message: { ...base, id: msgUuid(targetId), deleted: true } };
    if (p.type === 14) {
      const edited = unwrap(p.editedMessage);
      const etype = contentType(edited);
      const text = edited && etype ? textOf(etype, edited) : undefined;
      if (!text) return { kind: "skip", reason: "edit_no_text" };
      return { kind: "message", message: { ...base, id: msgUuid(targetId), text, edited: true } };
    }
    return { kind: "skip", reason: `protocol_${p.type ?? "?"}` };
  }
  if (type === "reactionMessage" || type === "pollUpdateMessage" || type === "keepInChatMessage") return { kind: "skip", reason: type };

  const ctx = contextOf(type, inner);
  if (ctx?.stanzaId) base.quoted_id = msgUuid(ctx.stanzaId);

  const media = mediaOf(type, inner);
  if (media) {
    const kind: BridgeMessageType = type === "stickerMessage" ? "image" : (type.replace("Message", "") as BridgeMessageType);
    const text = textOf(type, inner);
    return { kind: "message", message: { ...base, type: kind, ...(text ? { text } : {}), media: { url: o.mediaUrl(base.id), ...media } } };
  }
  if (type === "conversation" || type === "extendedTextMessage") {
    const text = textOf(type, inner) ?? "";
    return { kind: "message", message: { ...base, type: "text", text } };
  }
  if (type === "locationMessage" || type === "liveLocationMessage") {
    const l = type === "locationMessage" ? inner.locationMessage! : inner.liveLocationMessage!;
    const lat = Number(l.degreesLatitude);
    const lng = Number(l.degreesLongitude);
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return { kind: "skip", reason: "bad_location" };
    const name = type === "locationMessage" ? [inner.locationMessage!.name, inner.locationMessage!.address].filter(Boolean).join(", ") : (inner.liveLocationMessage!.caption ?? "");
    const text = name || `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    return { kind: "message", message: { ...base, type: "geo", text, location: { lat, lng } } };
  }
  const vcard = vcardOf(inner);
  if (vcard) {
    const stem = vcard.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").trim().slice(0, 60) || "contact";
    return {
      kind: "message",
      message: { ...base, type: "vcard", text: vcard.name, media: { url: o.mediaUrl(base.id), mime: "text/vcard", filename: `${stem}.vcf`, size: Buffer.byteLength(vcard.vcard) } },
    };
  }
  return { kind: "message", message: { ...base, type: "unsupported", raw: { type } } };
}

/** Статус доставки из обновления сообщения (только свои исходящие). */
export function mapStatus(key: proto.IMessageKey, status: number | null | undefined): { id: string; status: "sent" | "delivered" | "read" | "failed" } | null {
  if (!key.id || key.fromMe !== true) return null;
  const s = statusOf(status);
  if (!s) return null;
  return { id: msgUuid(key.id), status: s === "error" ? "failed" : s };
}

/** Пропущенный звонок в WhatsApp (событие звонка со статусом timeout). */
export function mapMissedCall(call: { id: string; from: string; status: string; date: Date; isGroup?: boolean }, resolveLid: (lid: string) => string | null, callUuidOf: (id: string) => string): BridgeMessage | null {
  if (call.status !== "timeout" || call.isGroup) return null;
  const phone = phoneFromJid(call.from) ?? (isLidJid(call.from) ? resolveLid(lidUser(call.from)!) : null);
  if (!phone) return null;
  return { id: callUuidOf(call.id), chat_id: phone, ts: call.date.toISOString(), from_me: false, type: "missing_call" };
}
