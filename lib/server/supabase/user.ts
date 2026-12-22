import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { coreEnv } from "../env";
import { AUTH_COOKIE_FLAGS, withAuthFlags } from "./cookies";

/**
 * Клиент от имени вошедшего пользователя: публичный ключ + JWT из cookie, работает RLS.
 * Создаётся на каждый запрос. Используется для ЧТЕНИЯ и для входа/выхода/MFA.
 */
export async function createUserClient() {
  const env = coreEnv();
  const store = await cookies();
  return createServerClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    cookieOptions: AUTH_COOKIE_FLAGS,
    cookies: {
      getAll() {
        return store.getAll();
      },
      setAll(toSet) {
        try {
          for (const { name, value, options } of toSet) store.set(name, value, withAuthFlags(options));
        } catch {
          // Server Component не может писать cookie — сессию обновляет proxy.ts на каждом запросе.
        }
      },
    },
  });
}
