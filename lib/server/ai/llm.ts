import "server-only";
import { REPLY_SCHEMA, TRANSCRIBE_PROMPT } from "@/lib/ai/prompt";
import { geminiConfig, openaiConfig } from "../env";
import { AiError, type AiGenerateInput, type AiGenerateResult } from "./errors";
import { geminiGenerate, geminiModel, geminiRetryAfterSec } from "./gemini";
import { openaiGenerate, openaiRetryAfterSec, openaiTranscribe } from "./openai";

// Выбор поставщика ИИ: OpenAI, если на сервере есть его ключ, иначе Gemini, иначе ИИ не отвечает. Остальной код
// (очередь, проверки, режим «только новым клиентам») от поставщика не зависит.

export type AiProvider = "openai" | "gemini";

export function aiProvider(): AiProvider | null {
  if (openaiConfig()) return "openai";
  if (geminiConfig()) return "gemini";
  return null;
}

export const aiConfigured = (): boolean => aiProvider() !== null;

/** Для вкладки «ИИ»: какой поставщик и модель работают сейчас. */
export function aiStatus(): { provider: AiProvider; label: string; model: string } | null {
  const o = openaiConfig();
  if (o) return { provider: "openai", label: "OpenAI", model: o.model };
  const g = geminiConfig();
  return g ? { provider: "gemini", label: "Gemini", model: geminiModel() ?? g.models[0]! } : null;
}

export function aiModel(): string | null {
  return aiStatus()?.model ?? null;
}

export function aiRetryAfterSec(): number {
  return aiProvider() === "openai" ? openaiRetryAfterSec() : geminiRetryAfterSec();
}

export async function aiGenerate(o: AiGenerateInput, requestId: string): Promise<AiGenerateResult> {
  switch (aiProvider()) {
    case "openai":
      return openaiGenerate(o, requestId);
    case "gemini":
      return geminiGenerate(
        {
          ...(o.system ? { system: o.system } : {}),
          contents: o.turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
          ...(o.json ? { json: { schema: REPLY_SCHEMA } } : {}),
          ...(o.maxOutputTokens ? { maxOutputTokens: o.maxOutputTokens } : {}),
          ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
        },
        requestId,
      );
    default:
      throw new AiError("not_configured");
  }
}

/** Голосовое → текст («» — речи не разобрать). */
export async function aiTranscribe(o: { bytes: Buffer; mime: string }, requestId: string): Promise<string> {
  switch (aiProvider()) {
    case "openai":
      return openaiTranscribe(o, requestId);
    case "gemini": {
      const r = await geminiGenerate(
        { contents: [{ role: "user", parts: [{ inlineData: { mimeType: o.mime, data: o.bytes.toString("base64") } }, { text: TRANSCRIBE_PROMPT }] }], temperature: 0, maxOutputTokens: 2048 },
        requestId,
      );
      return r.text.trim();
    }
    default:
      throw new AiError("not_configured");
  }
}
