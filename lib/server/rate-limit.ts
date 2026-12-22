import "server-only";
import { createHmac } from "node:crypto";
import { coreEnv } from "./env";
import { AppError, rateLimited } from "./errors";
import { errorFields, log } from "./log";
import { createAdminClient } from "./supabase/admin";

/**
 * Ключ лимита: область + HMAC от частей. Сырые IP и email в базе не хранятся.
 * Пример: rlKey("login_ip", ip) → "login_ip:3f9a…".
 */
export function rlKey(scope: string, ...parts: string[]): string {
  const mac = createHmac("sha256", coreEnv().RATE_LIMIT_HMAC_KEY).update(parts.join("|")).digest("hex");
  return `${scope}:${mac.slice(0, 40)}`;
}

async function callLimit(fn: "svc_rate_limit_hit", key: string, max: number, windowSec: number, requestId: string): Promise<boolean> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.rpc(fn, { p_key: key, p_max: max, p_window_s: windowSec });
  if (error) {
    log.error("rate_limit_failed", { request_id: requestId, scope: key.split(":")[0], ...errorFields(error) });
    throw new AppError("internal", "Что-то пошло не так. Попробуйте ещё раз.");
  }
  return data === true;
}

/**
 * Окно с фиксированной длительностью в Postgres (svc_rate_limit_hit), без Redis: каждая попытка считается.
 * Ошибка базы = отказ (fail closed): лимит не должен «тихо» выключаться.
 */
export async function rateLimit(key: string, max: number, windowSec: number, requestId: string): Promise<void> {
  if (!(await callLimit("svc_rate_limit_hit", key, max, windowSec, requestId))) throw rateLimited();
}

// ── Ступенчатая блокировка входа (app.login_lockouts): 1, 3, 5, 15, 30 мин, дальше +30 ──

/** До какого момента ключ заблокирован; null — можно пробовать. Ошибка базы = отказ. */
export async function lockedUntil(key: string, requestId: string): Promise<Date | null> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.rpc("svc_login_check", { p_key: key });
  if (error) {
    log.error("login_lock_check_failed", { request_id: requestId, scope: key.split(":")[0], ...errorFields(error) });
    throw new AppError("internal", "Что-то пошло не так. Попробуйте ещё раз.");
  }
  return typeof data === "string" ? new Date(data) : null;
}

/** Неудачная попытка; `step` — после скольких неудач подряд включается очередная пауза. */
export async function recordLoginFailure(key: string, step: number, requestId: string): Promise<Date | null> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.rpc("svc_login_failure", { p_key: key, p_step: step });
  if (error) {
    log.error("login_lock_failure_failed", { request_id: requestId, scope: key.split(":")[0], ...errorFields(error) });
    throw new AppError("internal", "Что-то пошло не так. Попробуйте ещё раз.");
  }
  return typeof data === "string" ? new Date(data) : null;
}

/** Успешный вход — счётчик неудач обнуляется. Ошибка не мешает входу. */
export async function clearLoginFailures(key: string, requestId: string): Promise<void> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { error } = await admin.rpc("svc_login_success", { p_key: key });
  if (error) log.warn("login_lock_clear_failed", { request_id: requestId, scope: key.split(":")[0], ...errorFields(error) });
}
