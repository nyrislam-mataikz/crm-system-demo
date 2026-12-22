import { describe, expect, it } from "vitest";
import { WA_ERROR_TEXT, waErrorKind } from "@/lib/wa/errors";
import { normalizeBridgeMessage, normalizeBridgeStatus } from "@/lib/wa/normalize";
import { bridgeChannelSchema, bridgeEnvelopeSchema, bridgeMessageSchema, bridgeStatusSchema } from "@/lib/wa/schema";

// События моста WhatsApp → данные для базы (тот же контракт, что у Wazzup).

const ID = "5f1c2a3b-4d5e-4f60-8a71-82b3c4d5e6f7";
const CHANNEL = "aaaaaaaa-0000-4000-8000-00000000abcd";
const NOW = new Date("2026-11-05T10:00:00Z");

function msg(extra: Record<string, unknown>) {
  return bridgeMessageSchema.parse({ id: ID, channel_external_id: CHANNEL, chat_id: "77011234567", ts: "2026-11-05T09:59:58.000Z", from_me: false, type: "text", ...extra });
}

describe("мост WhatsApp: разбор сообщения", () => {
  it("текст клиента: телефон — из id чата", () => {
    const m = normalizeBridgeMessage(msg({ text: "Здравствуйте! Сколько стоит дверь?", contact_name: "Айгерим" }), NOW);
    expect(m).toEqual({
      external_id: ID,
      channel_external_id: CHANNEL,
      chat_type: "whatsapp",
      chat_id: "77011234567",
      ts: "2026-11-05T09:59:58.000Z",
      is_echo: false,
      type: "text",
      body: "Здравствуйте! Сколько стоит дверь?",
      contact: { name: "Айгерим", phone: "+77011234567" },
      preview: "Здравствуйте! Сколько стоит дверь?",
    });
  });

  it("фото с подписью: адрес файла на мосте, имя файла", () => {
    const m = normalizeBridgeMessage(msg({ type: "image", text: "вот такую", media: { url: `http://127.0.0.1:3400/media/${ID}?t=abc`, mime: "image/jpeg", filename: "photo.jpg", size: 100 } }), NOW);
    expect(m.content_uri).toBe(`http://127.0.0.1:3400/media/${ID}?t=abc`);
    expect(m.filename).toBe("photo.jpg");
    expect(m.preview).toBe("📷 Фото · вот такую");
    expect(normalizeBridgeMessage(msg({ type: "image", media: { url: "http://127.0.0.1:3400/media/x", filename: "sticker.webp" } }), NOW).preview).toBe("Стикер");
  });

  it("адрес с учётными данными или не http — отбрасывается", () => {
    expect(normalizeBridgeMessage(msg({ type: "image", media: { url: "http://user:pw@127.0.0.1:3400/media/x" } }), NOW).content_uri).toBeUndefined();
    expect(normalizeBridgeMessage(msg({ type: "document", media: { url: "ftp://x/y" } }), NOW).content_uri).toBeUndefined();
  });

  it("своё эхо, ответ с телефона и история", () => {
    const own = normalizeBridgeMessage(msg({ from_me: true, own: true, status: "delivered", text: "Ответ" }), NOW);
    expect(own).toMatchObject({ is_echo: true, own: true, status: "delivered" });
    expect(own.contact).toBeUndefined();
    const phone = normalizeBridgeMessage(msg({ from_me: true, status: "read", text: "С телефона" }), NOW);
    expect(phone.own).toBeUndefined();
    const hist = normalizeBridgeMessage(msg({ history: true, text: "старое" }), NOW);
    expect(hist.history).toBe(true);
    // статус у входящего не бывает
    expect(normalizeBridgeMessage(msg({ status: "read", text: "x" }), NOW).status).toBeUndefined();
  });

  it("геолокация, контакт, пропущенный звонок, правка, удаление", () => {
    const geo = normalizeBridgeMessage(msg({ type: "geo", text: "Дом", location: { lat: 42.3155141, lng: 69.5869071 } }), NOW);
    expect(geo.location).toEqual({ lat: 42.315514, lng: 69.586907 });
    expect(geo.preview).toBe("📍 Геолокация");
    expect(normalizeBridgeMessage(msg({ type: "geo", location: { lat: 95, lng: 0 } }), NOW).location).toBeUndefined();
    const vcard = normalizeBridgeMessage(msg({ type: "vcard", text: "Дамир", media: { url: "http://127.0.0.1:3400/media/v", mime: "text/vcard", filename: "Дамир.vcf" } }), NOW);
    expect(vcard.preview).toBe("👤 Контакт");
    expect(normalizeBridgeMessage(msg({ type: "missing_call" }), NOW).preview).toBe("📞 Пропущенный звонок в WhatsApp");
    expect(normalizeBridgeMessage(msg({ text: "новый", edited: true }), NOW).is_edited).toBe(true);
    expect(normalizeBridgeMessage(msg({ deleted: true }), NOW).is_deleted).toBe(true);
  });

  it("неподдерживаемое — с коротким описанием", () => {
    const m = normalizeBridgeMessage(msg({ type: "unsupported", raw: { type: "pollCreationMessage" } }), NOW);
    expect(m.raw).toEqual({ type: "pollCreationMessage" });
    expect(m.preview).toBe("Сообщение не поддерживается");
  });

  it("кривые необязательные блоки не валят сообщение; обязательные — валят", () => {
    const m = bridgeMessageSchema.parse({ id: ID, channel_external_id: CHANNEL, chat_id: "77011234567", ts: "x", from_me: false, type: "text", media: "oops", location: { lat: "a" }, status: "weird" });
    expect(m.media).toBeUndefined();
    expect(m.location).toBeUndefined();
    expect(m.status).toBeUndefined();
    expect(normalizeBridgeMessage(m, NOW).ts).toBe(NOW.toISOString());
    expect(bridgeMessageSchema.safeParse({ id: "not-uuid", channel_external_id: CHANNEL, chat_id: "77011234567", ts: "x", from_me: false, type: "text" }).success).toBe(false);
    expect(bridgeMessageSchema.safeParse({ id: ID, channel_external_id: CHANNEL, chat_id: "abc", ts: "x", from_me: false, type: "text" }).success).toBe(false);
    expect(bridgeMessageSchema.safeParse({ id: ID, channel_external_id: CHANNEL, chat_id: "77011234567", ts: "x", from_me: false, type: "poll" }).success).toBe(false);
  });

  it("статусы и канал", () => {
    expect(normalizeBridgeStatus(bridgeStatusSchema.parse({ id: ID, status: "read", at: "2026-11-05T09:59:58Z" }), NOW)).toEqual({ external_id: ID, status: "read", at: "2026-11-05T09:59:58.000Z" });
    expect(normalizeBridgeStatus(bridgeStatusSchema.parse({ id: ID, status: "failed", at: "bad", error_code: "E1" }), NOW)).toEqual({ external_id: ID, status: "failed", at: NOW.toISOString(), error_code: "E1" });
    expect(bridgeChannelSchema.parse({ external_id: CHANNEL, plain_id: "77000000001", state: "active", name: "DEMO" })).toEqual({ external_id: CHANNEL, plain_id: "77000000001", state: "active", name: "DEMO" });
    expect(bridgeChannelSchema.safeParse({ external_id: CHANNEL, plain_id: "77000000001", state: "bad state" }).success).toBe(false);
    expect(bridgeEnvelopeSchema.parse({ messages: [{}], statuses: [], channel: {} })).toMatchObject({ messages: [{}] });
  });

  it("тексты ошибок", () => {
    expect(waErrorKind("bad_contact")).toBe("bad_contact");
    expect(waErrorKind("whatever", 503)).toBe("not_connected");
    expect(waErrorKind(null, 500)).toBe("error");
    // обрыв связи — не повод перепривязывать телефон: текст без QR, без названия старого сервиса
    expect(WA_ERROR_TEXT.not_connected).toContain("не подключён");
    expect(WA_ERROR_TEXT.not_connected).not.toContain("QR");
  });

  it("текст под неотправленным сообщением — без Wazzup", async () => {
    const { chatErrorText } = await import("@/lib/wa/errors");
    for (const code of ["not_connected", "bridge_unreachable", "channel_off", "CHANNEL_NO_MONEY", "MESSAGES_IS_SPAM", "BAD_CONTACT", "SOMETHING", null]) {
      expect(chatErrorText(code)).not.toMatch(/wazzup/i);
    }
    expect(chatErrorText("bridge_unreachable")).toBe(WA_ERROR_TEXT.not_connected);
    expect(chatErrorText("bad_contact")).toBe(WA_ERROR_TEXT.bad_contact);
  });
});

describe("здоровье моста: подключён, но не читает", () => {
  it("тревога — только когда много нерасшифрованных и ни одного прочитанного", async () => {
    const { isUndecryptable } = await import("@/lib/wa/health");
    expect(isUndecryptable(null)).toBe(false);
    expect(isUndecryptable({ failed1h: 4, ok1h: 0 })).toBe(false);
    expect(isUndecryptable({ failed1h: 50, ok1h: 0 })).toBe(true);
    expect(isUndecryptable({ failed1h: 50, ok1h: 3 })).toBe(false);
  });
});
