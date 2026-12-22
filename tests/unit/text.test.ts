import { describe, expect, it } from "vitest";
import { mergeFirstPage } from "@/components/inbox/list";
import { sanitizeFilename } from "@/lib/chat/media-types";
import { cleanLine, cleanText, stableStringify, truncate, wellFormedDeep } from "@/lib/text";
import { normalizeWazzupMessage } from "@/lib/wazzup/normalize";
import { wazzupMessageSchema } from "@/lib/wazzup/schema";

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

describe("обрезка строк по символам", () => {
  it("эмодзи на границе не разрезается пополам", () => {
    const s = `${"а".repeat(199)}😀хвост`;
    const cut = truncate(s, 200);
    expect(LONE_SURROGATE.test(cut)).toBe(false);
    expect(Array.from(cut)).toHaveLength(200);
    expect(cut.endsWith("😀")).toBe(true);
    // JSON без «половинок» — такой Postgres примет
    expect(JSON.stringify(cut)).not.toMatch(/\\ud83d"/);
  });

  it("одиночный суррогат заменяется", () => {
    expect(truncate("x\ud83d", 10)).toBe("x�");
  });

  it("короткая строка — без изменений", () => {
    expect(truncate("Привет 👋", 200)).toBe("Привет 👋");
  });

  it("превью длинного сообщения с эмодзи на границе — корректный Unicode", () => {
    const text = `${"Д".repeat(199)}🚪 дверь`;
    const msg = wazzupMessageSchema.parse({
      messageId: "f66c53a6-957a-46b2-b41b-5a2ef4844bcb",
      channelId: "e0629e11-0f67-4567-92a9-2237e91ec1b9",
      chatType: "whatsapp",
      chatId: "77011234567",
      dateTime: "2026-10-21T10:00:00.000Z",
      type: "text",
      text,
    });
    const m = normalizeWazzupMessage(msg)!;
    expect(LONE_SURROGATE.test(m.preview)).toBe(false);
    expect(Array.from(m.preview).length).toBeLessThanOrEqual(200);
  });

  it("имя файла с эмодзи обрезается по символам", () => {
    const name = sanitizeFilename(`${"😀".repeat(130)}.pdf`)!;
    expect(LONE_SURROGATE.test(name)).toBe(false);
    expect(Array.from(name)).toHaveLength(120);
    expect(name.endsWith(".pdf")).toBe(true);
  });

  it("данные вебхука целиком приводятся к корректному Unicode", () => {
    expect(wellFormedDeep({ a: ["ok", "bad\udc00"], "k\ud800": 1 })).toEqual({ a: ["ok", "bad�"], "k�": 1 });
  });
});

describe("очистка текста из мессенджеров", () => {
  it("сообщение: управляющие символы и знаки направления текста убираются, переносы строк остаются", () => {
    expect(cleanText("  Привет\u0000\u202e\n как дела?\t ", 100)).toBe("Привет\n как дела?");
    expect(cleanText("   ", 100)).toBeUndefined();
    expect(cleanText(null, 100)).toBeUndefined();
    expect(cleanText("😀".repeat(10), 3)).toBe("😀😀😀");
  });

  it("имя: одна строка", () => {
    expect(cleanLine("Айгерим\n\nК.\u200f", 50)).toBe("Айгерим К.");
    expect(cleanLine("\u0007", 50)).toBeUndefined();
  });
});

describe("ключ очереди сбоев", () => {
  it("не зависит от порядка ключей (jsonb хранит их по-своему)", () => {
    expect(stableStringify({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } })).toBe(stableStringify({ a: { c: null, d: [1, { x: 1, y: 2 }] }, b: 1 }));
    expect(stableStringify({ a: 1, skip: undefined })).toBe('{"a":1}');
  });
});

describe("список чатов: обновление первой страницы", () => {
  const t = (id: string, at: string) => ({ id, lastMessageAt: at });

  it("догруженные чаты не пропадают", () => {
    const prev = [t("c", "2026-10-21T10:00:00Z"), t("b", "2026-10-21T09:00:00Z"), t("a", "2026-10-21T08:00:00Z")];
    // свежая страница из двух: новый чат «d» сверху, «c» на месте
    const fresh = [t("d", "2026-10-21T11:00:00Z"), t("c", "2026-10-21T10:00:00Z")];
    expect(mergeFirstPage(prev, fresh, true).map((x) => x.id)).toEqual(["d", "c", "b", "a"]);
  });

  it("чат, поднявшийся наверх, не дублируется", () => {
    const prev = [t("c", "2026-10-21T10:00:00Z"), t("b", "2026-10-21T09:00:00Z"), t("a", "2026-10-21T08:00:00Z")];
    const fresh = [t("a", "2026-10-21T12:00:00Z"), t("c", "2026-10-21T10:00:00Z")];
    expect(mergeFirstPage(prev, fresh, true).map((x) => x.id)).toEqual(["a", "c", "b"]);
  });

  it("свежая страница — весь список: берём её целиком", () => {
    const prev = [t("x", "2026-10-21T10:00:00Z")];
    expect(mergeFirstPage(prev, [t("y", "2026-10-21T11:00:00Z")], false).map((x) => x.id)).toEqual(["y"]);
  });
});
