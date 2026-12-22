import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedOutboundKinds, canWriteFirst, chatTextLimit, defaultChannelLabel } from "@/lib/chat/limits";
import { isAllowedMediaHost, sniffMime } from "@/lib/chat/media-types";
import { nextStatus } from "@/lib/chat/status";
import { wazzupErrorKind, wazzupErrorText } from "@/lib/wazzup/errors";
import { normalizeWazzupMessage, normalizeWazzupStatus, parseCoordinates } from "@/lib/wazzup/normalize";
import { channelSchema, errorBodySchema, webhookEnvelopeSchema, wazzupMessageSchema, wazzupStatusSchema } from "@/lib/wazzup/schema";

const MSG_ID = "F66C53A6-957A-46B2-B41B-5A2EF4844BCB";
const CHANNEL = "e0629e11-0f67-4567-92a9-2237e91ec1b9";
const NOW = new Date("2026-10-21T10:00:00Z");

function msg(extra: Record<string, unknown>) {
  return wazzupMessageSchema.parse({
    messageId: MSG_ID,
    channelId: CHANNEL,
    chatType: "whatsapp",
    chatId: "77011234567",
    dateTime: "2026-10-21T09:59:58.002Z",
    type: "text",
    ...extra,
  });
}

describe("Wazzup: разбор сообщения из вебхука", () => {
  it("текст клиента из WhatsApp", () => {
    const m = normalizeWazzupMessage(msg({ text: "Здравствуйте! Сколько стоит дверь?", contact: { name: "Айгерим" }, isEcho: false, status: "inbound" }), NOW)!;
    expect(m).toMatchObject({
      external_id: MSG_ID.toLowerCase(),
      channel_external_id: CHANNEL,
      chat_type: "whatsapp",
      chat_id: "77011234567",
      ts: "2026-10-21T09:59:58.002Z",
      is_echo: false,
      type: "text",
      body: "Здравствуйте! Сколько стоит дверь?",
      contact: { name: "Айгерим" },
      preview: "Здравствуйте! Сколько стоит дверь?",
    });
    // статус «inbound» у входящего — не статус доставки
    expect(m.status).toBeUndefined();
  });

  it("фото: ссылка на файл и имя из адреса, подпись в превью", () => {
    const m = normalizeWazzupMessage(
      msg({ type: "image", contentUri: "https://store.wazzup24.com/3a55c2920912de4b6a66d24568470dd4ad367c34/?filename=door.jpg", text: "вот такую" }),
      NOW,
    )!;
    expect(m.content_uri).toContain("store.wazzup24.com");
    expect(m.filename).toBe("door.jpg");
    expect(m.preview).toBe("📷 Фото · вот такую");
  });

  it("стикер приходит как фото с файлом .was", () => {
    const m = normalizeWazzupMessage(msg({ type: "image", contentUri: "https://store.wazzup24.com/abc/?filename=sticker.was" }), NOW)!;
    expect(m.preview).toBe("Стикер");
  });

  it("геолокация: координаты из текста", () => {
    const m = normalizeWazzupMessage(msg({ type: "geo", text: "42.315514, 69.586907" }), NOW)!;
    expect(m.location).toEqual({ lat: 42.315514, lng: 69.586907 });
    expect(m.preview).toBe("📍 Геолокация");
  });

  it("ответ сотрудника из Wazzup или с телефона (эхо): статус и автор", () => {
    const m = normalizeWazzupMessage(
      msg({ isEcho: true, status: "delivered", authorName: "Менеджер Алия", authorId: "11111111-2222-4333-8444-555555555555", sentFromApp: true, text: "Добрый день" }),
      NOW,
    )!;
    expect(m).toMatchObject({ is_echo: true, status: "delivered", author_name: "Менеджер Алия", author_id: "11111111-2222-4333-8444-555555555555", sent_from_app: true });
  });

  it("автор не из CRM (не uuid) — не передаём", () => {
    const m = normalizeWazzupMessage(msg({ isEcho: true, authorId: "78596324", text: "ok" }), NOW)!;
    expect(m.author_id).toBeUndefined();
  });

  it("правка и удаление в мессенджере", () => {
    expect(normalizeWazzupMessage(msg({ isEdited: true, text: "новый текст" }), NOW)).toMatchObject({ is_edited: true, body: "новый текст" });
    expect(normalizeWazzupMessage(msg({ isDeleted: true }), NOW)).toMatchObject({ is_deleted: true });
  });

  it("Telegram: телефон контакта — в E.164, никнейм без @", () => {
    const m = normalizeWazzupMessage(msg({ chatType: "telegram", chatId: "123456789", contact: { name: "Aigerim", username: "@door_lover", phone: "77011234567" } }), NOW)!;
    expect(m.contact).toEqual({ name: "Aigerim", username: "door_lover", phone: "+77011234567" });
  });

  it("WhatsApp-чат не номером — не заявка (непонятно, кто клиент)", () => {
    expect(normalizeWazzupMessage(msg({ chatId: "abc@g.us" }), NOW)).toBeNull();
  });

  it("групповые чаты проходят разбор, их отсекает база (не заявки)", () => {
    expect(normalizeWazzupMessage(msg({ chatType: "whatsgroup", chatId: "120363041234567890" }), NOW)?.chat_type).toBe("whatsgroup");
  });

  it("неизвестный тип — сохраняем сырые данные с ограничением", () => {
    const m = normalizeWazzupMessage(msg({ type: "poll_v9", text: "?" }), NOW)!;
    expect(m.type).toBe("unknown");
    expect(m.raw).toBeTruthy();
    const big = normalizeWazzupMessage(msg({ type: "poll_v9", extra: "x".repeat(20_000) }), NOW)!;
    expect(big.raw).toEqual({ truncated: true });
  });

  it("непонятный необязательный блок не роняет сообщение", () => {
    const m = wazzupMessageSchema.safeParse({ messageId: MSG_ID, channelId: CHANNEL, chatType: "whatsapp", chatId: "77011234567", type: "text", text: "hi", contact: "oops", error: 5 });
    expect(m.success).toBe(true);
  });

  it("сообщение без id или с чужим id канала — отклоняется", () => {
    expect(wazzupMessageSchema.safeParse({ channelId: CHANNEL, chatType: "whatsapp", chatId: "1", type: "text" }).success).toBe(false);
    expect(wazzupMessageSchema.safeParse({ messageId: MSG_ID, channelId: "../../x", chatType: "whatsapp", chatId: "1", type: "text" }).success).toBe(false);
  });

  it("время сообщения — из Wazzup, а без него — время получения", () => {
    expect(normalizeWazzupMessage(msg({ dateTime: "мусор" }), NOW)!.ts).toBe(NOW.toISOString());
  });
});

describe("Wazzup: прочее из вебхука", () => {
  it("конверт: тестовый запрос при подключении", () => {
    expect(webhookEnvelopeSchema.parse({ test: true }).test).toBe(true);
  });

  it("статусы: ошибка → «не доставлено», правка — не статус доставки", () => {
    const failed = normalizeWazzupStatus(
      wazzupStatusSchema.parse({ messageId: MSG_ID, timestamp: "2026-10-21T10:00:01Z", status: "error", error: { error: "BAD_CONTACT", description: "no whatsapp" } }),
    );
    expect(failed).toEqual({ external_id: MSG_ID.toLowerCase(), status: "failed", at: "2026-10-21T10:00:01.000Z", error_code: "BAD_CONTACT", error_text: "no whatsapp" });
    expect(normalizeWazzupStatus(wazzupStatusSchema.parse({ messageId: MSG_ID, status: "edited" }))).toBeNull();
    expect(normalizeWazzupStatus(wazzupStatusSchema.parse({ messageId: MSG_ID, status: "read" }), NOW)?.status).toBe("read");
  });

  it("канал: проверка формата", () => {
    expect(channelSchema.safeParse({ channelId: CHANNEL, transport: "whatsapp", plainId: "77000000001", state: "active" }).success).toBe(true);
    expect(channelSchema.safeParse({ channelId: CHANNEL, transport: "WhatsApp; DROP", state: "active" }).success).toBe(false);
  });

  it("координаты: из ссылки и с неверными значениями", () => {
    expect(parseCoordinates("https://maps.google.com/?q=42.3155,69.5869")).toEqual({ lat: 42.3155, lng: 69.5869 });
    expect(parseCoordinates("99.1234, 69.1234")).toBeUndefined();
    expect(parseCoordinates("улица Байтурсынова 1")).toBeUndefined();
  });
});

describe("Wazzup: ошибки отправки — понятный текст", () => {
  it("коды из документации", () => {
    expect(wazzupErrorKind("BAD_CONTACT")).toBe("bad_contact");
    expect(wazzupErrorKind("repeatedCrmMessageId")).toBe("duplicate");
    expect(wazzupErrorKind("REPEATED_CRM_MESSAGE_ID")).toBe("duplicate");
    expect(wazzupErrorKind("CHANNEL_NO_MONEY")).toBe("not_paid");
    expect(wazzupErrorKind("MESSAGE_CHANNEL_UNAVAILABLE")).toBe("channel_unavailable");
    expect(wazzupErrorKind("CHANNEL_BLOCKED")).toBe("channel_unavailable");
    expect(wazzupErrorKind("MESSAGES_NOT_TEXT_FIRST")).toBe("write_first_forbidden");
    expect(wazzupErrorKind("MESSAGES_TOO_LONG_TELEGRAM")).toBe("too_long");
    expect(wazzupErrorKind("MESSAGES_CONTENT_SIZE_EXCEEDED")).toBe("file_rejected");
    expect(wazzupErrorKind("MESSAGES_IS_SPAM")).toBe("spam");
    expect(wazzupErrorKind(null, 401)).toBe("bad_key");
    expect(wazzupErrorKind(null, 429)).toBe("rate_limited");
    expect(wazzupErrorKind("SOMETHING_NEW")).toBe("error");
    expect(wazzupErrorText("BAD_CONTACT")).toMatch(/нет в WhatsApp/);
  });

  it("тело ошибки — в обоих видах", () => {
    expect(errorBodySchema.parse({ error: "CHANNEL_NOT_FOUND", description: "x" }).error).toBe("CHANNEL_NOT_FOUND");
    expect(errorBodySchema.parse({ error: { code: "NO_SUCH_ACCOUNT" } }).error).toEqual({ code: "NO_SUCH_ACCOUNT" });
  });
});

describe("ограничения мессенджеров", () => {
  it("длина текста и файлы", () => {
    expect(chatTextLimit("whatsapp")).toBe(10_000);
    expect(chatTextLimit("whatsapp", "wapi")).toBe(4096);
    expect(chatTextLimit("telegram")).toBe(4096);
    expect(chatTextLimit("instagram")).toBe(1000);
    expect(allowedOutboundKinds("instagram")).toEqual(["image"]);
    expect(allowedOutboundKinds("whatsapp")).toContain("document");
    expect(canWriteFirst("whatsapp")).toBe(true);
    expect(canWriteFirst("tgapi")).toBe(false);
  });

  it("название канала по умолчанию", () => {
    expect(defaultChannelLabel("whatsapp", "77000000001")).toBe("WhatsApp +7 700 000 00 01");
    expect(defaultChannelLabel("tgapi", "demodoors")).toBe("Telegram demodoors");
    expect(defaultChannelLabel("instagram", null)).toBe("Instagram");
    expect(Array.from(defaultChannelLabel("instagram", "x".repeat(100)))).toHaveLength(60);
  });

  it("файлы скачиваем только из хранилища Wazzup и только по https", () => {
    expect(isAllowedMediaHost("https://store.wazzup24.com/abc/?filename=a.jpg")).toBe(true);
    expect(isAllowedMediaHost("http://store.wazzup24.com/abc")).toBe(false);
    expect(isAllowedMediaHost("https://store.wazzup24.com.evil.kz/abc")).toBe(false);
    expect(isAllowedMediaHost("https://user:pass@store.wazzup24.com/abc")).toBe(false);
    expect(isAllowedMediaHost("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedMediaHost("http://127.0.0.1:3299/files/a.jpg", "http://127.0.0.1:3299")).toBe(true);
  });

  it("визитка (vCard) определяется по содержимому", () => {
    const bytes = new TextEncoder().encode("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Айгерим\r\nEND:VCARD\r\n");
    expect(sniffMime(bytes, null)).toBe("text/vcard");
  });

  it("статус доставки только вперёд", () => {
    expect(nextStatus("pending", "accepted")).toBe("accepted");
    expect(nextStatus("read", "sent")).toBe("read");
    expect(nextStatus("failed", "delivered")).toBe("delivered");
    expect(nextStatus("delivered", "failed")).toBe("delivered");
  });
});

describe("Wazzup: настройки окружения", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function freshEnv() {
    vi.resetModules();
    return import("@/lib/server/env");
  }

  it("в боевой сборке имитатор игнорируется", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WAZZUP_MOCK_URL", "http://127.0.0.1:3299");
    const { wazzupConfig } = await freshEnv();
    expect(wazzupConfig().apiOrigin).toBe("https://api.wazzup24.com");
    expect(wazzupConfig().mockOrigin).toBeNull();
  });

  it("в разработке — только локальный адрес", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("WAZZUP_MOCK_URL", "http://evil.example:3299");
    expect((await freshEnv()).wazzupConfig().apiOrigin).toBe("https://api.wazzup24.com");
    vi.stubEnv("WAZZUP_MOCK_URL", "http://127.0.0.1:3299");
    expect((await freshEnv()).wazzupConfig().apiOrigin).toBe("http://127.0.0.1:3299");
  });

  it("ключ и лимит файлов — только допустимые значения", async () => {
    vi.stubEnv("WAZZUP_API_KEY", "abc def\r\nX-Evil: 1");
    vi.stubEnv("CHAT_MEDIA_MAX_BYTES", "999999999999");
    const { wazzupConfig } = await freshEnv();
    expect(wazzupConfig().apiKey).toBeNull();
    expect(wazzupConfig().mediaMaxBytes).toBe(26_214_400);
  });

  it("без длинного секрета вебхук выключен", async () => {
    vi.stubEnv("WAZZUP_WEBHOOK_TOKEN", "short");
    expect((await freshEnv()).wazzupWebhookToken()).toBeNull();
    vi.stubEnv("WAZZUP_WEBHOOK_TOKEN", "x".repeat(31) + "/");
    expect((await freshEnv()).wazzupWebhookToken()).toBeNull();
    vi.stubEnv("WAZZUP_WEBHOOK_TOKEN", "a".repeat(48));
    expect((await freshEnv()).wazzupWebhookToken()).toBe("a".repeat(48));
  });
});
