import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callUuid, channelUuid, lidUser, mediaToken, mediaTokenOk, msgUuid, phoneFromJid, uuidFrom } from "../../wa-bridge/src/ids.ts";
import { chatOf, contentType, mapMessage, mapMissedCall, mapStatus, statusOf, toNum, unwrap, vcardOf, type MapOptions } from "../../wa-bridge/src/map.ts";
import { Outbox } from "../../wa-bridge/src/outbox.ts";
import { Store } from "../../wa-bridge/src/store.ts";

// Мост WhatsApp: чистые части (без сети и сокета). Сообщение Baileys → событие для CRM, id, очередь, память.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Msg = Parameters<typeof mapMessage>[0];

function msg(over: Partial<Msg> & { message?: Msg["message"] }): Msg {
  return {
    key: { remoteJid: "77011234567@s.whatsapp.net", fromMe: false, id: "3EB0A1B2C3D4E5F6" },
    messageTimestamp: 1793800000,
    pushName: "Айгерим",
    ...over,
  } as Msg;
}

const opts: MapOptions = {
  resolveLid: (lid) => (lid === "111222333" ? "77051112233" : null),
  mediaUrl: (uuid) => `http://127.0.0.1:3400/media/${uuid}?t=abc`,
  isOwn: (id) => id === "OWN1",
  now: new Date("2026-11-05T10:00:00Z"),
};

function expectMessage(r: ReturnType<typeof mapMessage>) {
  expect(r.kind).toBe("message");
  if (r.kind !== "message") throw new Error("not a message");
  return r.message;
}

describe("идентификаторы", () => {
  it("uuid из id WhatsApp — детерминированный и в формате v4", () => {
    const a = msgUuid("3EB0A1B2C3D4E5F6");
    expect(a).toMatch(UUID_RE);
    expect(msgUuid("3EB0A1B2C3D4E5F6")).toBe(a);
    expect(msgUuid("3EB0A1B2C3D4E5F7")).not.toBe(a);
    // разные пространства — разные id
    expect(callUuid("3EB0A1B2C3D4E5F6")).not.toBe(a);
    expect(channelUuid("77000000001")).toMatch(UUID_RE);
    // закреплённое значение: смена алгоритма задвоила бы всю переписку
    expect(uuidFrom("demo-wa:msg", "ABC")).toBe("d2b35767-36dc-4ef7-863a-8790e0b40426");
  });

  it("номер из jid", () => {
    expect(phoneFromJid("77011234567@s.whatsapp.net")).toBe("77011234567");
    expect(phoneFromJid("77011234567:12@s.whatsapp.net")).toBe("77011234567");
    expect(phoneFromJid("77011234567@c.us")).toBe("77011234567");
    expect(phoneFromJid("120363000000@g.us")).toBeNull();
    expect(phoneFromJid("111222333@lid")).toBeNull();
    expect(phoneFromJid("abc@s.whatsapp.net")).toBeNull();
    expect(lidUser("111222333:5@lid")).toBe("111222333");
  });

  it("подпись ссылки на файл", () => {
    const t = mediaToken("s".repeat(40), "11111111-1111-4111-8111-111111111111");
    expect(t).toMatch(/^[0-9a-f]{32}$/);
    expect(mediaTokenOk("s".repeat(40), "11111111-1111-4111-8111-111111111111", t)).toBe(true);
    expect(mediaTokenOk("s".repeat(40), "11111111-1111-4111-8111-111111111112", t)).toBe(false);
    expect(mediaTokenOk("x".repeat(40), "11111111-1111-4111-8111-111111111111", t)).toBe(false);
  });
});

describe("разбор содержимого", () => {
  it("снимает обёртки и находит тип", () => {
    const inner = unwrap({ ephemeralMessage: { message: { viewOnceMessageV2: { message: { imageMessage: { mimetype: "image/jpeg" } } } } } });
    expect(contentType(inner)).toBe("imageMessage");
    expect(contentType({ senderKeyDistributionMessage: {}, messageContextInfo: {}, conversation: "x" })).toBe("conversation");
  });

  it("числа из Long", () => {
    expect(toNum(5)).toBe(5);
    expect(toNum({ low: 1793800000, high: 0 })).toBe(1793800000);
    expect(toNum({ low: 0, high: 1 })).toBe(4294967296);
    expect(toNum({ low: 7, high: 0, toNumber: () => 7 })).toBe(7);
    expect(toNum(null)).toBeNull();
  });

  it("статусы доставки", () => {
    expect(statusOf(2)).toBe("sent");
    expect(statusOf(3)).toBe("delivered");
    expect(statusOf(4)).toBe("read");
    expect(statusOf(5)).toBe("read");
    expect(statusOf(0)).toBe("error");
    expect(statusOf(1)).toBeUndefined();
  });

  it("vcard одного и нескольких контактов", () => {
    expect(vcardOf({ contactMessage: { displayName: "Дамир", vcard: "BEGIN:VCARD\nEND:VCARD" } })).toEqual({ name: "Дамир", vcard: "BEGIN:VCARD\nEND:VCARD" });
    const many = vcardOf({ contactsArrayMessage: { displayName: "2 контакта", contacts: [{ vcard: "A" }, { vcard: "B" }] } })!;
    expect(many.vcard).toBe("A\nB");
  });
});

describe("сообщение WhatsApp → событие CRM", () => {
  it("текст клиента", () => {
    const m = expectMessage(mapMessage(msg({ message: { conversation: "Здравствуйте! Сколько стоит дверь?" } }), opts));
    expect(m).toEqual({
      id: msgUuid("3EB0A1B2C3D4E5F6"),
      chat_id: "77011234567",
      ts: "2026-11-04T13:46:40.000Z",
      from_me: false,
      type: "text",
      text: "Здравствуйте! Сколько стоит дверь?",
      contact_name: "Айгерим",
    });
  });

  it("ответ с цитатой", () => {
    const m = expectMessage(mapMessage(msg({ message: { extendedTextMessage: { text: "Да, этот", contextInfo: { stanzaId: "QUOTED1" } } } }), opts));
    expect(m.text).toBe("Да, этот");
    expect(m.quoted_id).toBe(msgUuid("QUOTED1"));
  });

  it("фото с подписью: файл по адресу моста", () => {
    const m = expectMessage(mapMessage(msg({ message: { imageMessage: { mimetype: "image/jpeg", caption: "вот такую", fileLength: 12345 } } }), opts));
    expect(m.type).toBe("image");
    expect(m.text).toBe("вот такую");
    expect(m.media).toEqual({ url: `http://127.0.0.1:3400/media/${m.id}?t=abc`, mime: "image/jpeg", filename: "photo.jpg", size: 12345 });
  });

  it("голосовое, документ, видео, стикер", () => {
    expect(expectMessage(mapMessage(msg({ message: { audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true } } }), opts)).media).toMatchObject({ mime: "audio/ogg", filename: "voice.ogg" });
    const doc = expectMessage(mapMessage(msg({ message: { documentMessage: { mimetype: "application/pdf", fileName: "Договор №12.pdf", caption: "смотрите" } } }), opts));
    expect(doc.type).toBe("document");
    expect(doc.media).toMatchObject({ mime: "application/pdf", filename: "Договор №12.pdf" });
    expect(doc.text).toBe("смотрите");
    expect(expectMessage(mapMessage(msg({ message: { videoMessage: { mimetype: "video/mp4" } } }), opts)).media).toMatchObject({ filename: "video.mp4" });
    const sticker = expectMessage(mapMessage(msg({ message: { stickerMessage: { mimetype: "image/webp" } } }), opts));
    expect(sticker.type).toBe("image");
    expect(sticker.media?.filename).toBe("sticker.webp");
  });

  it("документ с подписью — в обёртке", () => {
    const m = expectMessage(mapMessage(msg({ message: { documentWithCaptionMessage: { message: { documentMessage: { mimetype: "application/pdf", fileName: "a.pdf", caption: "подпись" } } } } }), opts));
    expect(m.type).toBe("document");
    expect(m.text).toBe("подпись");
  });

  it("геолокация", () => {
    const m = expectMessage(mapMessage(msg({ message: { locationMessage: { degreesLatitude: 42.315514, degreesLongitude: 69.586907, name: "Дом", address: "ул. Абая 1" } } }), opts));
    expect(m.type).toBe("geo");
    expect(m.location).toEqual({ lat: 42.315514, lng: 69.586907 });
    expect(m.text).toBe("Дом, ул. Абая 1");
    const bare = expectMessage(mapMessage(msg({ message: { locationMessage: { degreesLatitude: 42.3, degreesLongitude: 69.5 } } }), opts));
    expect(bare.text).toBe("42.300000, 69.500000");
  });

  it("контакт: файл vcard", () => {
    const m = expectMessage(mapMessage(msg({ message: { contactMessage: { displayName: "Дамир / Сосед", vcard: "BEGIN:VCARD\nEND:VCARD" } } }), opts));
    expect(m.type).toBe("vcard");
    expect(m.text).toBe("Дамир / Сосед");
    expect(m.media).toMatchObject({ mime: "text/vcard", filename: "Дамир   Сосед.vcf", size: 21 });
  });

  it("удаление и правка — по id исходного сообщения", () => {
    const del = expectMessage(mapMessage(msg({ message: { protocolMessage: { type: 0, key: { id: "ORIG1" } } } }), opts));
    expect(del).toMatchObject({ id: msgUuid("ORIG1"), deleted: true });
    const edit = expectMessage(mapMessage(msg({ message: { protocolMessage: { type: 14, key: { id: "ORIG1" }, editedMessage: { conversation: "новый текст" } } } }), opts));
    expect(edit).toMatchObject({ id: msgUuid("ORIG1"), text: "новый текст", edited: true });
    expect(mapMessage(msg({ message: { protocolMessage: { type: 3, key: { id: "ORIG1" } } } }), opts).kind).toBe("skip");
  });

  it("реакции, группы, рассылки и каналы — не заявки", () => {
    expect(mapMessage(msg({ message: { reactionMessage: { text: "👍", key: { id: "X" } } } }), opts).kind).toBe("skip");
    expect(mapMessage(msg({ key: { remoteJid: "120363000000@g.us", fromMe: false, id: "G1" }, message: { conversation: "hi" } }), opts)).toEqual({ kind: "skip", reason: "not_private" });
    expect(mapMessage(msg({ key: { remoteJid: "status@broadcast", fromMe: false, id: "S1" }, message: { conversation: "hi" } }), opts).kind).toBe("skip");
    expect(mapMessage(msg({ key: { remoteJid: "123@newsletter", fromMe: false, id: "N1" }, message: { conversation: "hi" } }), opts).kind).toBe("skip");
    expect(mapMessage(msg({ message: { pollCreationMessage: { name: "Опрос" } } }), opts)).toMatchObject({ kind: "message", message: { type: "unsupported", raw: { type: "pollCreationMessage" } } });
  });

  it("анонимный id (lid): по remoteJidAlt (Baileys 7), по памяти, иначе ждём", () => {
    const bySender = expectMessage(mapMessage(msg({ key: { remoteJid: "999888777@lid", fromMe: false, id: "L1", remoteJidAlt: "77017654321@s.whatsapp.net" }, message: { conversation: "x" } }), opts));
    expect(bySender.chat_id).toBe("77017654321");
    const byMemory = expectMessage(mapMessage(msg({ key: { remoteJid: "111222333@lid", fromMe: false, id: "L2" }, message: { conversation: "x" } }), opts));
    expect(byMemory.chat_id).toBe("77051112233");
    expect(mapMessage(msg({ key: { remoteJid: "555@lid", fromMe: false, id: "L3" }, message: { conversation: "x" } }), opts)).toEqual({ kind: "unresolved_lid", lid: "555" });
    expect(chatOf(msg({ key: { remoteJid: "77011234567@s.whatsapp.net", fromMe: false, id: "A" } }), () => null)).toEqual({ phone: "77011234567" });
  });

  it("своё исходящее: эхо из CRM и ответ с телефона", () => {
    const own = expectMessage(mapMessage(msg({ key: { remoteJid: "77011234567@s.whatsapp.net", fromMe: true, id: "OWN1" }, status: 3, message: { conversation: "Ответ из CRM" } }), opts));
    expect(own).toMatchObject({ from_me: true, own: true, status: "delivered" });
    expect(own.contact_name).toBeUndefined();
    const phone = expectMessage(mapMessage(msg({ key: { remoteJid: "77011234567@s.whatsapp.net", fromMe: true, id: "PH1" }, status: 2, message: { conversation: "С телефона" } }), opts));
    expect(phone).toMatchObject({ from_me: true, status: "sent" });
    expect(phone.own).toBeUndefined();
  });

  it("история: помечается, время — из сообщения; без времени — сейчас", () => {
    const h = expectMessage(mapMessage(msg({ message: { conversation: "старое" } }), { ...opts, history: true }));
    expect(h.history).toBe(true);
    const noTs = expectMessage(mapMessage(msg({ messageTimestamp: undefined, message: { conversation: "x" } }), opts));
    expect(noTs.ts).toBe("2026-11-05T10:00:00.000Z");
  });

  it("пропущенный звонок — из заглушки сообщения", () => {
    const m = expectMessage(mapMessage(msg({ messageStubType: 40, message: undefined }), opts));
    expect(m.type).toBe("missing_call");
  });

  it("пустое — пропуск", () => {
    expect(mapMessage(msg({ message: undefined }), opts)).toEqual({ kind: "skip", reason: "empty" });
    expect(mapMessage(msg({ key: { remoteJid: "77011234567@s.whatsapp.net", fromMe: false, id: undefined } }), opts).kind).toBe("skip");
  });
});

describe("статусы и звонки", () => {
  it("статус — только для своих исходящих", () => {
    expect(mapStatus({ id: "A1", fromMe: true }, 4)).toEqual({ id: msgUuid("A1"), status: "read" });
    expect(mapStatus({ id: "A1", fromMe: true }, 0)).toEqual({ id: msgUuid("A1"), status: "failed" });
    expect(mapStatus({ id: "A1", fromMe: false }, 4)).toBeNull();
    expect(mapStatus({ id: "A1", fromMe: true }, 1)).toBeNull();
  });

  it("пропущенный звонок — только timeout, не группа", () => {
    const d = new Date("2026-11-05T09:00:00Z");
    expect(mapMissedCall({ id: "C1", from: "77011234567@s.whatsapp.net", status: "timeout", date: d }, () => null, callUuid)).toEqual({
      id: callUuid("C1"),
      chat_id: "77011234567",
      ts: "2026-11-05T09:00:00.000Z",
      from_me: false,
      type: "missing_call",
    });
    expect(mapMissedCall({ id: "C2", from: "77011234567@s.whatsapp.net", status: "reject", date: d }, () => null, callUuid)).toBeNull();
    expect(mapMissedCall({ id: "C3", from: "1@g.us", status: "timeout", date: d, isGroup: true }, () => null, callUuid)).toBeNull();
  });
});

describe("память и очередь на диске", () => {
  const dirs: string[] = [];
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), "wa-bridge-test-"));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("сообщения, lid и отправленные переживают перезапуск", () => {
    const dir = tmp();
    const s1 = new Store(dir);
    s1.put(msg({ key: { remoteJid: "77011234567@s.whatsapp.net", fromMe: false, id: "M1" }, message: { conversation: "x" } }));
    s1.setLid("111", "77011234567");
    s1.markSent("S1");
    // старое (90 дней) при перезагрузке выбрасывается
    s1.put(msg({ key: { remoteJid: "77011234567@s.whatsapp.net", fromMe: false, id: "OLD" }, messageTimestamp: Math.floor(Date.now() / 1000) - 90 * 86400, message: { conversation: "old" } }));
    expect(s1.getByUuid(msgUuid("M1"))?.key.id).toBe("M1");
    // meta пишется с задержкой — дождёмся
    return new Promise<void>((resolve) =>
      setTimeout(() => {
        const s2 = new Store(dir);
        expect(s2.get("M1")?.message?.conversation).toBe("x");
        expect(s2.get("OLD")).toBeUndefined();
        expect(s2.resolveLid("111")).toBe("77011234567");
        expect(s2.isSent("S1")).toBe(true);
        expect(s2.isSent("S2")).toBe(false);
        resolve();
      }, 1200),
    );
  });

  it("очередь: событие ждёт, пока CRM недоступна, потом уходит по порядку; позиция сохраняется", async () => {
    const dir = tmp();
    const got: unknown[] = [];
    let fail = true;
    const o1 = new Outbox(dir, async (batch) => {
      if (fail) return "retry";
      got.push(batch);
      return "ok";
    });
    o1.push({ messages: [{ id: "a", chat_id: "1", ts: "t", from_me: false, type: "text" }] });
    o1.push({ statuses: [{ id: "a", status: "read", at: "t" }] });
    await new Promise((r) => setTimeout(r, 50));
    expect(o1.length).toBe(2);
    expect(o1.lastError).toMatch(/retry/);
    fail = false;
    o1.kick(0);
    await new Promise((r) => setTimeout(r, 2500));
    expect(o1.length).toBe(0);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ messages: [{ id: "a" }], statuses: [{ id: "a", status: "read" }] });
    expect(readFileSync(join(dir, "outbox.pos"), "utf8")).toBe("2");
    // после перезапуска доставленное не повторяется
    const o2 = new Outbox(dir, async () => "ok");
    expect(o2.length).toBe(0);
  });
});

describe("журнал моста: ключи шифрования libsignal не печатаются", () => {
  it("строки libsignal — только текст, без сессии; прочее — как есть", async () => {
    const { scrubConsoleArgs, installSignalLogFilter } = await import("../../wa-bridge/src/quiet-signal.ts");
    const session = { currentRatchet: { ephemeralKeyPair: { privKey: Buffer.from("secret") } } };
    expect(scrubConsoleArgs(["Closing session:", session])).toEqual(["libsignal: Closing session"]);
    expect(scrubConsoleArgs(["Removing old closed session:", session])).toEqual(["libsignal: Removing old closed session"]);
    expect(scrubConsoleArgs(["Opening session:", session])).toEqual(["libsignal: Opening session"]);
    expect(scrubConsoleArgs(["обычная строка", 1])).toEqual(["обычная строка", 1]);

    const printed: unknown[][] = [];
    const fake = { log: (...a: unknown[]) => printed.push(a), info: (...a: unknown[]) => printed.push(a), warn: (...a: unknown[]) => printed.push(a), error: (...a: unknown[]) => printed.push(a), debug: (...a: unknown[]) => printed.push(a) };
    installSignalLogFilter(fake);
    fake.info("Closing session:", session);
    fake.warn("Session already closed", session);
    fake.error("Session error:Error: x");
    expect(JSON.stringify(printed)).not.toContain("privKey");
    expect(printed).toEqual([["libsignal: Closing session"], ["libsignal: Session already closed"], ["Session error:Error: x"]]);
  });
});
