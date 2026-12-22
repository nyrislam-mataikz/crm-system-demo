import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { geminiConfig, openaiConfig } from "@/lib/server/env";
import { AiError } from "@/lib/server/ai/errors";
import { aiProvider } from "@/lib/server/ai/llm";
import { openaiGenerate, openaiTranscribe } from "@/lib/server/ai/openai";

const OK_KEY = "sk-proj-Abc123_def-456GHI789jkl0mnoPQRstuvwxyz";

// Ключи ИИ: OpenAI («sk-…», проектные «sk-proj-…») и Gemini («AIza…» и новый «AQ.…» с точкой); мусор — ИИ выключен.
describe("ключи ИИ", () => {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", "");
  });

  it("OpenAI: принимает обычные и проектные ключи, модель по умолчанию — gpt-6-luna", () => {
    vi.stubEnv("OPENAI_API_KEY", OK_KEY);
    expect(openaiConfig()).toMatchObject({ model: "gpt-6-luna", transcribeModel: "gpt-transcribe", reasoning: "low", apiOrigin: "https://api.openai.com" });
    vi.stubEnv("OPENAI_API_KEY", "sk-abcdefghijklmnopqrstuvwxyz0123456789");
    expect(openaiConfig()).not.toBeNull();
  });

  it("OpenAI: пустой, чужой или с посторонними символами — ИИ выключен", () => {
    for (const key of ["", "sk-short", "AIzaSyD-test_key_0123456789abcdefghijk", "sk-abc def ghijklmnopqrstuvwxyz", "sk-abcdefghijklmnopqrstuvwxyz\nOPENAI_MODEL=x"]) {
      vi.stubEnv("OPENAI_API_KEY", key);
      expect(openaiConfig()).toBeNull();
    }
  });

  it("OpenAI: свои модели и глубина раздумий; мусор в настройках заменяется значениями по умолчанию", () => {
    vi.stubEnv("OPENAI_API_KEY", OK_KEY);
    vi.stubEnv("OPENAI_MODEL", "gpt-6-luna-2026");
    vi.stubEnv("OPENAI_REASONING", "none");
    expect(openaiConfig()).toMatchObject({ model: "gpt-6-luna-2026", reasoning: "none" });
    vi.stubEnv("OPENAI_MODEL", "BAD MODEL!");
    vi.stubEnv("OPENAI_REASONING", "extreme");
    expect(openaiConfig()).toMatchObject({ model: "gpt-6-luna", reasoning: "low" });
  });

  it("Gemini: старый и новый вид ключа", () => {
    vi.stubEnv("GEMINI_API_KEY", "AIzaSyD-test_key_0123456789abcdefghijk");
    expect(geminiConfig()?.models[0]).toBe("gemini-3.1-flash-lite");
    vi.stubEnv("GEMINI_API_KEY", "AQ.Ab8RTestKey_0123456789-abcdefghijklmnopqrstuv");
    expect(geminiConfig()).not.toBeNull();
    for (const key of ["", "short.key", "AQ.Ab8R key with spaces 0123456789"]) {
      vi.stubEnv("GEMINI_API_KEY", key);
      expect(geminiConfig()).toBeNull();
    }
  });

  it("поставщик: есть ключ OpenAI — он; иначе Gemini; иначе никто", () => {
    expect(aiProvider()).toBeNull();
    vi.stubEnv("GEMINI_API_KEY", "AQ.Ab8RTestKey_0123456789-abcdefghijklmnopqrstuv");
    expect(aiProvider()).toBe("gemini");
    vi.stubEnv("OPENAI_API_KEY", OK_KEY);
    expect(aiProvider()).toBe("openai");
  });
});

describe("OpenAI: запросы и ответы", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubEnv("OPENAI_API_KEY", OK_KEY);
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const reply = (content: string, extra: object = {}) => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop", ...extra }], usage: { prompt_tokens: 120, completion_tokens: 30 } }), { status: 200 });
  const bodyOf = (call: number) => JSON.parse(fetchMock.mock.calls[call]![1].body as string);

  it("ответ: роли, строгий JSON, ключ только в заголовке, токены считаются", async () => {
    fetchMock.mockResolvedValueOnce(reply('{"reply":"Здравствуйте!","handoff":false}'));
    const r = await openaiGenerate({ system: "Инструкция", turns: [{ role: "user", text: "Привет" }, { role: "model", text: "Здравствуйте" }, { role: "user", text: "Цена?" }], json: true }, "req");
    expect(r).toEqual({ text: '{"reply":"Здравствуйте!","handoff":false}', model: "gpt-6-luna", tokensIn: 120, tokensOut: 30 });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(init.headers.Authorization).toBe(`Bearer ${OK_KEY}`);
    const b = bodyOf(0);
    expect(JSON.stringify(b)).not.toContain(OK_KEY);
    expect(b.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(b.response_format.json_schema.strict).toBe(true);
    expect(b.reasoning_effort).toBe("low");
    expect(b).not.toHaveProperty("temperature");
    expect(b.max_completion_tokens).toBeGreaterThan(2048);
  });

  it("модель не знает «глубину раздумий» (400) — повтор без неё", async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"error":{"message":"Unsupported parameter: reasoning_effort"}}', { status: 400 }));
    fetchMock.mockResolvedValueOnce(reply("ok"));
    const r = await openaiGenerate({ turns: [{ role: "user", text: "x" }] }, "req");
    expect(r.text).toBe("ok");
    expect(bodyOf(0)).toHaveProperty("reasoning_effort");
    expect(bodyOf(1)).not.toHaveProperty("reasoning_effort");
  });

  it.each([
    [401, '{"error":{"code":"invalid_api_key"}}', "bad_key"],
    [429, '{"error":{"code":"rate_limit_exceeded"}}', "quota"],
    [429, '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}', "billing"],
    [403, '{"error":{"code":"unsupported_country_region_territory"}}', "region"],
    [404, '{"error":{"code":"model_not_found"}}', "model_unavailable"],
    [503, "overloaded", "unavailable"],
  ])("ошибка %i → %s", async (status, body, kind) => {
    fetchMock.mockResolvedValueOnce(new Response(body, { status }));
    await expect(openaiGenerate({ turns: [{ role: "user", text: "x" }] }, "req")).rejects.toMatchObject({ kind, constructor: AiError });
  });

  it("отказ модели и фильтр безопасности — blocked", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: null, refusal: "no" }, finish_reason: "stop" }] }), { status: 200 }));
    await expect(openaiGenerate({ turns: [{ role: "user", text: "x" }] }, "req")).rejects.toMatchObject({ kind: "blocked" });
  });

  it("расшифровка голосового: файл, модель gpt-transcribe, текст без пробелов по краям", async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"text":"  Сәлеметсіз бе  "}', { status: 200 }));
    const text = await openaiTranscribe({ bytes: Buffer.from("OggS"), mime: "audio/ogg; codecs=opus".split(";")[0]! }, "req");
    expect(text).toBe("Сәлеметсіз бе");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/audio/transcriptions");
    const form = init.body as FormData;
    expect(form.get("model")).toBe("gpt-transcribe");
    expect((form.get("file") as File).name).toBe("voice.ogg");
  });
});
