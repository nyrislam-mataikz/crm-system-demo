import "server-only";
import { createClient } from "@supabase/supabase-js";
import { coreEnv } from "../env";

/**
 * Проверка текущего пароля отдельным клиентом без cookie: сессия пользователя не меняется.
 * Созданная для проверки сессия сразу закрывается.
 */
export async function verifyPassword(email: string, password: string): Promise<boolean> {
  const env = coreEnv();
  const client = createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) return false;
  await client.auth.signOut({ scope: "local" });
  return true;
}
