import "server-only";
import { AppError, type ActionErrorCode } from "./errors";
import { errorFields, log } from "./log";

// Общее для маршрутов API (опрос из браузера, загрузки): единый формат ошибок без подробностей.

const HTTP_STATUS: Record<ActionErrorCode, number> = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  invalid: 400,
  conflict: 409,
  guard: 409,
  rate_limited: 429,
  internal: 500,
};

export function jsonNoStore(data: unknown, init: ResponseInit = {}): Response {
  return Response.json(data, { ...init, headers: { "Cache-Control": "no-store", ...(init.headers ?? {}) } });
}

/** Ошибка → JSON {error, message}. Текст — заранее написанный русский (AppError), иначе общий. */
export function apiError(err: unknown, requestId: string, route: string): Response {
  if (err instanceof Response) return err;
  if (err instanceof AppError) {
    if (err.code === "internal") log.error("api_failed", { route, request_id: requestId, ...errorFields(err) });
    return jsonNoStore({ error: err.code, message: err.message, requestId }, { status: HTTP_STATUS[err.code] });
  }
  log.error("api_failed", { route, request_id: requestId, ...errorFields(err) });
  return jsonNoStore({ error: "internal", message: "Что-то пошло не так. Попробуйте ещё раз.", requestId }, { status: 500 });
}

export class BodyTooLargeError extends Error {
  constructor() {
    super("body_too_large");
    this.name = "BodyTooLargeError";
  }
}

/**
 * Тело запроса с ограничением размера по ходу чтения (Content-Length не доказательство,
 * а тело без ограничения — способ занять память сервера).
 */
export async function readBodyCapped(req: Request, max: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) throw new BodyTooLargeError();
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new BodyTooLargeError();
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}
