// Ошибки ИИ-сервиса — общие для всех поставщиков (OpenAI, Gemini): логика очереди не зависит от того, кто отвечает.

export type AiErrorKind =
  | "not_configured"
  | "quota"
  | "billing"
  | "bad_key"
  | "region"
  | "model_unavailable"
  | "blocked"
  | "unavailable"
  | "timeout"
  | "bad_response";

export class AiError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    readonly status = 0,
  ) {
    super(kind);
  }
}

export const AI_ERROR_TEXT: Record<AiErrorKind, string> = {
  not_configured: "Ключ ИИ не задан на сервере.",
  quota: "Достигнут лимит запросов к ИИ — ИИ продолжит, когда лимит обновится.",
  billing: "На балансе ИИ закончились деньги — пополните баланс.",
  bad_key: "Сервис ИИ не принял ключ — проверьте ключ.",
  region: "Сервис ИИ недоступен из страны, где стоит сервер.",
  model_unavailable: "Модель ИИ недоступна для этого ключа.",
  blocked: "ИИ отказался отвечать на это сообщение (фильтр безопасности).",
  unavailable: "Сервис ИИ временно недоступен.",
  timeout: "ИИ не ответил вовремя.",
  bad_response: "ИИ вернул непонятный ответ.",
};

/** Один ход переписки для модели. */
export type AiTurn = { role: "user" | "model"; text: string };

export type AiGenerateInput = {
  system?: string;
  turns: AiTurn[];
  /** true — ответ строго JSON {reply, handoff} */
  json?: boolean;
  maxOutputTokens?: number;
  temperature?: number;
};

export type AiGenerateResult = { text: string; model: string; tokensIn: number; tokensOut: number };
