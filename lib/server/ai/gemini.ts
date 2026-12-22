import "server-only";
import { geminiConfig } from "../env";
import { errorFields, log } from "../log";
import { AiError, type AiErrorKind, type AiGenerateResult } from "./errors";

// Google Gemini (AI Studio, REST generateContent). У модели нет инструментов: она только пишет текст — сообщения
// клиента и база знаний не могут заставить её что-то сделать с данными. Ключ и содержимое переписки в журнал не пишем.

const TIMEOUT_MS = 30_000;

// ── Ограничитель частоты: бесплатный тариф даёт мало запросов в минуту; после 429 — пауза ──
const sent: number[] = [];
let cooldownUntil = 0;

function takeSlot(rpm: number): void {
  const now = Date.now();
  if (now < cooldownUntil) throw new AiError("quota", 429);
  while (sent.length && now - sent[0]! > 60_000) sent.shift();
  if (sent.length >= rpm) throw new AiError("quota", 429);
  sent.push(now);
}

/** Сколько ещё ждать, пока снова можно (для повтора задачи). */
export function geminiRetryAfterSec(): number {
  const now = Date.now();
  const byCooldown = cooldownUntil > now ? Math.ceil((cooldownUntil - now) / 1000) : 0;
  const bySlots = sent.length ? Math.max(0, Math.ceil((60_000 - (now - sent[0]!)) / 1000)) : 0;
  return Math.max(15, byCooldown, bySlots);
}

/** Модель, которая сработала последней (основная могла быть недоступна этому ключу). */
let workingModel: string | null = null;

export function geminiModel(): string | null {
  const cfg = geminiConfig();
  return cfg ? (workingModel && cfg.models.includes(workingModel) ? workingModel : cfg.models[0]!) : null;
}

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };
export type GeminiContent = { role: "user" | "model"; parts: Part[] };

export type GenerateResult = AiGenerateResult;

type ApiResponse = {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
};

function classify(status: number, body: string): AiErrorKind {
  if (status === 429 || /RESOURCE_EXHAUSTED/.test(body)) return "quota";
  if (/location is not supported/i.test(body)) return "region";
  if (status === 404 || /not found|is not supported|NOT_FOUND/i.test(body)) return "model_unavailable";
  if (status === 401 || status === 403 || /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/.test(body)) return status === 403 && !/API_KEY/.test(body) ? "model_unavailable" : "bad_key";
  if (status >= 500) return "unavailable";
  return "bad_response";
}

async function callModel(model: string, cfg: { apiKey: string; apiOrigin: string }, body: unknown, requestId: string): Promise<AiGenerateResult> {
  let res: Response;
  try {
    res = await fetch(`${cfg.apiOrigin}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    const timeout = (err as Error)?.name === "TimeoutError";
    log.warn("gemini_unreachable", { request_id: requestId, model, timeout, ...errorFields(err) });
    throw new AiError(timeout ? "timeout" : "unavailable");
  }
  const raw = await res.text();
  if (!res.ok) {
    const kind = classify(res.status, raw.slice(0, 2000));
    // текст ошибки Google без содержимого запроса; ключ в нём не бывает
    log.warn("gemini_error", { request_id: requestId, model, status: res.status, kind });
    if (kind === "quota") cooldownUntil = Date.now() + 60_000;
    throw new AiError(kind, res.status);
  }
  let data: ApiResponse;
  try {
    data = JSON.parse(raw) as ApiResponse;
  } catch {
    throw new AiError("bad_response", res.status);
  }
  if (data.promptFeedback?.blockReason) throw new AiError("blocked");
  const cand = data.candidates?.[0];
  if (!cand) throw new AiError("bad_response");
  if (cand.finishReason && /SAFETY|BLOCKLIST|PROHIBITED|SPII|RECITATION/.test(cand.finishReason)) throw new AiError("blocked");
  const text = (cand.content?.parts ?? [])
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("");
  return { text, model, tokensIn: data.usageMetadata?.promptTokenCount ?? 0, tokensOut: data.usageMetadata?.candidatesTokenCount ?? 0 };
}

/**
 * Один запрос к Gemini. Модели — по порядку: недоступная этому ключу (404/403) — следующая; первая сработавшая
 * запоминается. Лимит и сбои — ошибка AiError (задача повторится позже).
 */
export async function geminiGenerate(
  o: { system?: string; contents: GeminiContent[]; json?: { schema: unknown }; maxOutputTokens?: number; temperature?: number },
  requestId: string,
): Promise<AiGenerateResult> {
  const cfg = geminiConfig();
  if (!cfg) throw new AiError("not_configured");
  const body = {
    ...(o.system ? { systemInstruction: { parts: [{ text: o.system }] } } : {}),
    contents: o.contents,
    generationConfig: {
      temperature: o.temperature ?? 0.4,
      maxOutputTokens: o.maxOutputTokens ?? 2048,
      ...(o.json ? { responseMimeType: "application/json", responseSchema: o.json.schema } : {}),
    },
  };
  const order = workingModel && cfg.models.includes(workingModel) ? [workingModel, ...cfg.models.filter((m) => m !== workingModel)] : cfg.models;
  let last: AiError = new AiError("model_unavailable");
  for (const model of order) {
    takeSlot(cfg.rpm);
    try {
      const r = await callModel(model, cfg, body, requestId);
      workingModel = model;
      return r;
    } catch (err) {
      if (!(err instanceof AiError) || err.kind !== "model_unavailable") throw err;
      last = err;
    }
  }
  throw last;
}
