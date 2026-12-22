import { createHash, createHmac, timingSafeEqual } from "node:crypto";

// Идентификаторы. В CRM все внешние id — uuid (так устроена база с Wazzup), а у WhatsApp id сообщений — строки
// вроде «3EB0A1B2…». Поэтому id считается из строки детерминированно (sha256 → вид uuid v4): одно и то же
// сообщение всегда даёт один uuid, повторы отсекаются в базе.

export function uuidFrom(ns: string, id: string): string {
  const h = createHash("sha256").update(`${ns}\n${id}`).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export const msgUuid = (waId: string): string => uuidFrom("demo-wa:msg", waId);
export const callUuid = (callId: string): string => uuidFrom("demo-wa:call", callId);
export const channelUuid = (phone: string): string => uuidFrom("demo-wa:channel", phone);

/** Номер цифрами из jid «77011234567:3@s.whatsapp.net» (устройство после «:» отбрасывается). */
export function phoneFromJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const at = jid.indexOf("@");
  if (at < 0) return null;
  const server = jid.slice(at + 1);
  if (server !== "s.whatsapp.net" && server !== "c.us") return null;
  const user = jid.slice(0, at).split(":")[0] ?? "";
  return /^[1-9][0-9]{5,19}$/.test(user) ? user : null;
}

/** Пользователь из «1234567890@lid» (без устройства). */
export function lidUser(jid: string | null | undefined): string | null {
  if (!jid || !jid.endsWith("@lid")) return null;
  return jid.slice(0, jid.indexOf("@")).split(":")[0] || null;
}

export const isLidJid = (jid: string | null | undefined): boolean => Boolean(jid?.endsWith("@lid"));

/** jid из того, что приходит в событиях соответствий: «123…@lid» / «7701…@s.whatsapp.net» или только цифры. */
export function asJid(value: string | null | undefined, server: "lid" | "s.whatsapp.net"): string | null {
  if (!value) return null;
  return value.includes("@") ? value : `${value}@${server}`;
}

/** Личный чат (не группа, не рассылка, не канал). */
export function isPrivateJid(jid: string | null | undefined): boolean {
  return Boolean(jid && (jid.endsWith("@s.whatsapp.net") || jid.endsWith("@c.us") || jid.endsWith("@lid")));
}

/** Подпись ссылки на файл: CRM забирает файл по адресу с этой подписью (секрет общий). */
export function mediaToken(secret: string, uuid: string): string {
  return createHmac("sha256", secret).update(`media:${uuid}`).digest("hex").slice(0, 32);
}

export function mediaTokenOk(secret: string, uuid: string, token: string): boolean {
  const want = Buffer.from(mediaToken(secret, uuid));
  const got = Buffer.from(token);
  return want.length === got.length && timingSafeEqual(want, got);
}
