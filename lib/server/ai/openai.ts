import "server-only";
import { openaiConfig } from "../env";
import { errorFields, log } from "../log";
import { AiError, type AiErrorKind, type AiGenerateInput, type AiGenerateResult } from "./errors";

// OpenAI (Chat Completions + Transcriptions). У модели нет инструментов: она только пишет текст — сообщения клиента и
// база знаний не могут заставить её что-то сделать с данными. Ключ и содержимое переписки в журнал не пишем.
// GPT-6 Luna принимает текст и картинки, но не звук: голосовые расшифровывает отдельная модель (gpt-transcribe).

const TIMEOUT_MS = 40_000;
const TRANSCRIBE_TIMEOUT_MS = 60_000;

/** Схема ответа: {reply, handoff} (строгий JSON). */
const REPLY_JSON_SCHEMA = {
  name: "reply",
  strict: true,
  schema: {
    type: "object",
    properties: {
      reply: { type: "string", description: "Сообщение клиенту в WhatsApp" },
      handoff: { type: "boolean", description: "true — передать диалог менеджеру" },
    },
    required: ["reply", "handoff"],
    additionalProperties: false,
  },
} as const;

let cooldownUntil = 0;

export function openaiRetryAfterSec(): number {
  const now = Date.now();
  return Math.max(15, cooldownUntil > now ? Math.ceil((cooldownUntil - now) / 1000) : 0);
}

function classify(status: number, body: string): AiErrorKind {
  if (/insufficient_quota|exceeded your current quota|billing/i.test(body) && status === 429) return "billing";
  if (status === 429) return "quota";
  if (/unsupported_country|not available in your country|country, region, or territory/i.test(body)) return "region";
  if (status === 401 || /invalid_api_key|Incorrect API key/i.test(body)) return "bad_key";
  if (status === 404 || /model_not_found|does not exist|do not have access to the model/i.test(body)) return "model_unavailable";
  if (status === 403) return "model_unavailable";
  if (status >= 500) return "unavailable";
  return "bad_response";
}

async function post(path: string, cfg: { apiKey: string; apiOrigin: string }, init: { body: BodyInit; json?: boolean; timeoutMs: number }, what: string, requestId: string, model: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${cfg.apiOrigin}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}`, ...(init.json ? { "Content-Type": "application/json" } : {}) },
      body: init.body,
      signal: AbortSignal.timeout(init.timeoutMs),
      cache: "no-store",
    });
  } catch (err) {
    const timeout = (err as Error)?.name === "TimeoutError";
    log.warn("openai_unreachable", { request_id: requestId, what, model, timeout, ...errorFields(err) });
    throw new AiError(timeout ? "timeout" : "unavailable");
  }
  const raw = await res.text();
  if (!res.ok) {
    const kind = classify(res.status, raw.slice(0, 2000));
    // в журнал — только тип и статус; тело ответа может содержать фрагмент запроса
    log.warn("openai_error", { request_id: requestId, what, model, status: res.status, kind });
    if (kind === "quota") cooldownUntil = Date.now() + 60_000;
    throw new AiError(kind, res.status);
  }
  return raw;
}

type ChatResponse = {
  choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

/** Один ответ модели по переписке. */
export async function openaiGenerate(o: AiGenerateInput, requestId: string): Promise<AiGenerateResult> {
  const cfg = openaiConfig();
  if (!cfg) throw new AiError("not_configured");
  const base = {
    model: cfg.model,
    messages: [
      ...(o.system ? [{ role: "system", content: o.system }] : []),
      ...o.turns.map((t) => ({ role: t.role === "model" ? "assistant" : "user", content: t.text })),
    ],
    // «раздумья» модели тоже считаются в лимит ответа — оставляем запас сверх длины самого ответа
    max_completion_tokens: (o.maxOutputTokens ?? 2048) + 2048,
    ...(o.json ? { response_format: { type: "json_schema", json_schema: REPLY_JSON_SCHEMA } } : {}),
  };
  let raw: string;
  try {
    raw = await post("/v1/chat/completions", cfg, { body: JSON.stringify({ ...base, reasoning_effort: cfg.reasoning }), json: true, timeoutMs: TIMEOUT_MS }, "chat", requestId, cfg.model);
  } catch (err) {
    // модель не знает параметр «глубина раздумий» — повторяем без него
    if (!(err instanceof AiError) || err.kind !== "bad_response" || err.status !== 400) throw err;
    raw = await post("/v1/chat/completions", cfg, { body: JSON.stringify(base), json: true, timeoutMs: TIMEOUT_MS }, "chat_retry", requestId, cfg.model);
  }
  let data: ChatResponse;
  try {
    data = JSON.parse(raw) as ChatResponse;
  } catch {
    throw new AiError("bad_response");
  }
  const choice = data.choices?.[0];
  if (!choice) throw new AiError("bad_response");
  if (choice.message?.refusal || choice.finish_reason === "content_filter") throw new AiError("blocked");
  return { text: choice.message?.content ?? "", model: cfg.model, tokensIn: data.usage?.prompt_tokens ?? 0, tokensOut: data.usage?.completion_tokens ?? 0 };
}

const EXT: Record<string, string> = {
  "audio/ogg": "ogg",
  "audio/opus": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",
};

/** Голосовое → текст. Пустая строка — речи не разобрать. */
export async function openaiTranscribe(o: { bytes: Buffer; mime: string }, requestId: string): Promise<string> {
  const cfg = openaiConfig();
  if (!cfg) throw new AiError("not_configured");
  const ext = EXT[o.mime.toLowerCase()] ?? "ogg";
  const form = new FormData();
  form.append("model", cfg.transcribeModel);
  form.append("response_format", "json");
  form.append("file", new Blob([new Uint8Array(o.bytes)], { type: o.mime }), `voice.${ext}`);
  const raw = await post("/v1/audio/transcriptions", cfg, { body: form, timeoutMs: TRANSCRIBE_TIMEOUT_MS }, "transcribe", requestId, cfg.transcribeModel);
  try {
    const t = (JSON.parse(raw) as { text?: unknown }).text;
    return typeof t === "string" ? t.trim() : "";
  } catch {
    throw new AiError("bad_response");
  }
}
