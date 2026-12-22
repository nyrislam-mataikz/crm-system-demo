import "server-only";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import type { Role } from "@/lib/domain/policy";
import { requireActor, type SessionUser } from "./auth";
import { AppError, type ActionErrorCode } from "./errors";
import { errorFields, log } from "./log";
import { rateLimit, rlKey } from "./rate-limit";
import { getRequestId } from "./request";

export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ActionErrorCode; message: string; fieldErrors?: Record<string, string[]>; requestId?: string };

export type ActionContext = { user: SessionUser; requestId: string };

type ActionOptions<S extends z.ZodType, T, R extends Role> = {
  /** Имя для логов. */
  name: string;
  /** Схема входа — z.strictObject(...): лишние поля = ошибка (защита от mass assignment). */
  schema: S;
  roles: readonly R[];
  rateLimit?: { scope: string; max: number; windowSec: number };
  handler: (input: z.infer<S>, ctx: ActionContext & { user: SessionUser & { role: R } }) => Promise<T>;
};

/**
 * Единственная точка входа для любого изменения данных.
 * Порядок: роль → валидация → лимит → обработчик (внутри — assert*Access + can*() + запись) → результат.
 * Server Action — это публичный POST-эндпоинт, поэтому проверки внутри, а не только на странице.
 */
export function defineAction<S extends z.ZodType, T, R extends Role>(o: ActionOptions<S, T, R>) {
  return async function action(input: unknown): Promise<ActionResult<T>> {
    const requestId = await getRequestId();
    try {
      const user = await requireActor(o.roles);

      const parsed = o.schema.safeParse(input);
      if (!parsed.success) {
        const fieldErrors: Record<string, string[]> = {};
        for (const issue of parsed.error.issues) {
          const key = issue.path.join(".") || "_";
          (fieldErrors[key] ??= []).push(issue.message);
        }
        return { ok: false, error: "invalid", message: "Проверьте введённые данные.", fieldErrors };
      }

      if (o.rateLimit) {
        await rateLimit(rlKey(o.rateLimit.scope, user.id), o.rateLimit.max, o.rateLimit.windowSec, requestId);
      }

      const data = await o.handler(parsed.data, { user, requestId });
      return { ok: true, data };
    } catch (err) {
      // redirect()/notFound() внутри обработчика — это не ошибки, их обрабатывает Next
      unstable_rethrow(err);
      if (err instanceof AppError) {
        if (err.code === "internal") log.error("action_failed", { action: o.name, request_id: requestId, ...errorFields(err) });
        return { ok: false, error: err.code, message: err.message, requestId };
      }
      log.error("action_failed", { action: o.name, request_id: requestId, ...errorFields(err) });
      return { ok: false, error: "internal", message: "Что-то пошло не так. Попробуйте ещё раз.", requestId };
    }
  };
}
