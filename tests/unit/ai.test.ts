import { describe, expect, it } from "vitest";
import { buildTurns, decideBurst, isPaused, isWorkTime, scheduleAllows, type AiMessage } from "@/lib/ai/dialog";
import { buildSystemPrompt, parseReply, renderKnowledge, REPLY_MAX } from "@/lib/ai/prompt";

const now = new Date("2026-11-06T06:00:00Z"); // пт 11:00 по Алматы
let seq = 0;
const at = (minAgo: number) => new Date(now.getTime() - minAgo * 60_000).toISOString();
const msg = (p: Partial<AiMessage>): AiMessage => ({
  id: `m${++seq}`,
  direction: "in",
  origin: "customer",
  type: "text",
  body: "Здравствуйте",
  transcript: null,
  at: at(1),
  deleted: false,
  ...p,
});

describe("ИИ: когда отвечать", () => {
  it("пачка сообщений клиента после ответа компании — один ответ на последнее", () => {
    const list = [msg({ body: "Добрый день", at: at(30) }), msg({ direction: "out", origin: "crm", body: "Здравствуйте!", at: at(29) }), msg({ at: at(2) }), msg({ body: "Сколько стоит?", at: at(1) })];
    expect(decideBurst(list, now)).toEqual({ action: "reply", lastInboundId: list[3]!.id });
  });

  it("последним ответила компания — молчит", () => {
    expect(decideBurst([msg({}), msg({ direction: "out", origin: "app_echo" })], now)).toEqual({ action: "skip", reason: "answered" });
    expect(decideBurst([msg({}), msg({ direction: "out", origin: "ai" })], now)).toEqual({ action: "skip", reason: "answered" });
  });

  it("фото, видео или файл в пачке — не реагирует вообще (даже если есть текст)", () => {
    for (const type of ["image", "video", "document"]) {
      expect(decideBurst([msg({ body: "вот такую хочу" }), msg({ type, body: null })], now)).toEqual({ action: "skip", reason: "media" });
      expect(decideBurst([msg({ type, body: "подпись" })], now)).toEqual({ action: "skip", reason: "media" });
    }
  });

  it("фото было раньше, уже отвечали — новый вопрос текстом отвечается", () => {
    const list = [msg({ type: "image", body: null, at: at(20) }), msg({ direction: "out", origin: "crm", at: at(15) }), msg({ body: "А сроки?", at: at(1) })];
    expect(decideBurst(list, now).action).toBe("reply");
  });

  it("голосовое без расшифровки — сначала расшифровать; пустая расшифровка — молчит", () => {
    const voice = msg({ type: "audio", body: null });
    expect(decideBurst([voice], now)).toEqual({ action: "transcribe", audioIds: [voice.id] });
    expect(decideBurst([{ ...voice, transcript: "Сколько стоит дверь?" }], now).action).toBe("reply");
    expect(decideBurst([{ ...voice, transcript: "" }], now)).toEqual({ action: "skip", reason: "empty" });
  });

  it("старое сообщение (больше часа) — не отвечает; контакт, геолокация, звонок — не мешают и не вызывают ответ", () => {
    expect(decideBurst([msg({ at: at(61) })], now)).toEqual({ action: "skip", reason: "stale" });
    const list = [msg({ body: "Где вы находитесь?" }), msg({ type: "geo", body: null }), msg({ type: "missing_call", body: null })];
    expect(decideBurst(list, now)).toEqual({ action: "reply", lastInboundId: list[0]!.id });
    expect(decideBurst([msg({ type: "vcard", body: null })], now)).toEqual({ action: "skip", reason: "no_inbound" });
  });

  it("удалённое клиентом не считается", () => {
    expect(decideBurst([msg({ deleted: true })], now)).toEqual({ action: "skip", reason: "no_inbound" });
  });
});

describe("ИИ: контекст — последние сообщения, не вся переписка", () => {
  it("клиент — user, компания — model; подряд склеиваются; первая реплика — клиента; фото не попадают", () => {
    const list = [
      msg({ direction: "out", origin: "crm", body: "Акция!", at: at(50) }),
      msg({ body: "Здравствуйте", at: at(40) }),
      msg({ type: "image", body: null, at: at(39) }),
      msg({ body: "Есть двери 2700?", at: at(38) }),
      msg({ direction: "out", origin: "ai", body: "Да, есть.", at: at(37) }),
      msg({ type: "audio", body: null, transcript: "А цена?", at: at(1) }),
    ];
    expect(buildTurns(list, now)).toEqual([
      { role: "user", text: "Здравствуйте\nЕсть двери 2700?" },
      { role: "model", text: "Да, есть." },
      { role: "user", text: "[голосовое сообщение] А цена?" },
    ]);
  });

  it("не больше 20 сообщений и не старше 7 дней", () => {
    const many = Array.from({ length: 40 }, (_, i) => msg({ body: `вопрос ${i}`, direction: i % 2 ? "out" : "in", origin: i % 2 ? "crm" : "customer", at: at(40 - i) }));
    const turns = buildTurns(many, now);
    expect(turns.length).toBeLessThanOrEqual(20);
    expect(turns.at(-1)?.text).toBe("вопрос 39");
    expect(turns[0]?.role).toBe("user");
    expect(turns.some((t) => t.text === "вопрос 10")).toBe(false);
    expect(buildTurns([msg({ body: "давно", at: at(8 * 24 * 60) }), msg({ body: "сейчас" })], now)).toEqual([{ role: "user", text: "сейчас" }]);
  });
});

describe("ИИ: расписание и пауза", () => {
  const wh = { days: [1, 2, 3, 4, 5, 6], start: "09:00:00", end: "19:00:00" };
  it("рабочее время по Алматы", () => {
    expect(isWorkTime(now, wh)).toBe(true); // пт 11:00
    expect(isWorkTime(new Date("2026-11-06T14:30:00Z"), wh)).toBe(false); // пт 19:30
    expect(isWorkTime(new Date("2026-11-08T06:00:00Z"), wh)).toBe(false); // вс
  });
  it("«только в нерабочее время» молчит днём", () => {
    expect(scheduleAllows("off_hours", now, wh)).toBe(false);
    expect(scheduleAllows("work_hours", now, wh)).toBe(true);
    expect(scheduleAllows("always", now, wh)).toBe(true);
  });
  it("пауза в чате", () => {
    expect(isPaused(null, now)).toBe(false);
    expect(isPaused("infinity", now)).toBe(true);
    expect(isPaused(at(-30), now)).toBe(true);
    expect(isPaused(at(30), now)).toBe(false);
  });
});

describe("ИИ: инструкция и разбор ответа", () => {
  it("время — в конце: начало запроса одинаковое у всех ответов (кэш Google)", () => {
    const at = (iso: string) => buildSystemPrompt({ instructions: "Мы — DEMO.", knowledge: [{ title: "Цены", content: "от 120 000 ₸" }], handoffEnabled: true, now: new Date(iso) });
    const a = at("2026-11-11T05:00:00Z");
    const b = at("2026-11-11T09:30:00Z");
    expect(a).not.toBe(b);
    expect(a.slice(0, a.indexOf("Сейчас:"))).toBe(b.slice(0, b.indexOf("Сейчас:")));
    expect(a.trimEnd().split("\n").at(-1)).toMatch(/^Сейчас: /);
  });

  it("в инструкции — правила языка, факты только из базы, инструкция руководителя и база знаний", () => {
    const p = buildSystemPrompt({ instructions: "Мы — DEMO.", knowledge: [{ title: "Цены", content: "от 120 000 ₸" }], handoffEnabled: true, now });
    expect(p).toContain("Мы — DEMO.");
    expect(p).toContain("## Цены\nот 120 000 ₸");
    expect(p).toContain("на языке клиента");
    expect(p).toContain("handoff=true");
    // инструкция руководителя задаёт стиль (язык, длину, шаблоны), но не отменяет честность и «только факты из базы»
    expect(p).toContain("Инструкция руководителя важнее правил стиля");
    expect(p).toMatch(/! Если спросят, бот ли ты/);
    expect(p).toMatch(/! Факты .* только из инструкции и базы знаний/);
    expect(buildSystemPrompt({ instructions: "", knowledge: [], handoffEnabled: false, now })).toContain("всегда handoff=false");
  });

  it("база знаний больше лимита — обрезается по записям", () => {
    const big = { title: "x", content: "я".repeat(40_000) };
    const r = renderKnowledge([big, big]);
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThan(45_000);
  });

  it("ответ модели: JSON, JSON в ```-обёртке; мусор — пустой ответ; длинный — обрезается", () => {
    expect(parseReply('{"reply":"Здравствуйте!","handoff":false}')).toEqual({ reply: "Здравствуйте!", handoff: false });
    expect(parseReply('```json\n{"reply":"Передаю менеджеру","handoff":true}\n```')).toEqual({ reply: "Передаю менеджеру", handoff: true });
    expect(parseReply("не json")).toEqual({ reply: "", handoff: false });
    expect(parseReply('{"reply": 5}')).toEqual({ reply: "", handoff: false });
    expect(parseReply(JSON.stringify({ reply: "а".repeat(5000), handoff: false })).reply.length).toBe(REPLY_MAX);
  });
});
