import "server-only";
import { createClient } from "@supabase/supabase-js";
import { coreEnv } from "../env";

export type ActorKind = "user" | "system" | "cron" | "webhook" | "import";
export type ActorContext = { actorId: string | null; actorKind: ActorKind; requestId: string };

/**
 * Клиент с секретным ключом (обходит RLS). Только для ЗАПИСИ после проверки прав в коде,
 * вебхуков и крона. Автор действия уходит заголовком x-actor-id — его читает триггер аудита
 * (и доверяет ему только для service_role). Создаётся на каждый запрос, не синглтон.
 */
export function createAdminClient(ctx: ActorContext) {
  const env = coreEnv();
  return createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: {
      headers: {
        "x-actor-id": ctx.actorId ?? "",
        "x-actor-kind": ctx.actorKind,
        "x-request-id": ctx.requestId,
      },
    },
  });
}

export type AdminClient = ReturnType<typeof createAdminClient>;
