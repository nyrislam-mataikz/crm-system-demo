import "server-only";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import type { NextRequest, NextResponse } from "next/server";
import { coreEnv } from "../env";
import { getVerifiedClaims } from "./claims";
import { AUTH_COOKIE_FLAGS, withAuthFlags } from "./cookies";

type PendingCookie = { name: string; value: string; options: CookieOptions };

/**
 * Обновление сессии в proxy.ts на каждом запросе страницы (в том числе prefetch).
 * Новые cookie записываются и в запрос (их увидит рендер), и в ответ — через applyCookies,
 * который нужно вызвать на ЛЮБОМ ответе, включая редиректы, иначе ротация refresh-токена выкинет пользователя.
 */
export async function refreshSession(req: NextRequest): Promise<{
  userId: string | null;
  applyCookies: <T extends NextResponse>(res: T) => T;
}> {
  const env = coreEnv();
  const pending: PendingCookie[] = [];
  let cacheHeaders: Record<string, string> = {};

  const supabase = createServerClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    cookieOptions: AUTH_COOKIE_FLAGS,
    cookies: {
      getAll() {
        return req.cookies.getAll();
      },
      setAll(toSet, headers) {
        for (const c of toSet) {
          req.cookies.set(c.name, c.value);
          pending.push(c);
        }
        cacheHeaders = { ...cacheHeaders, ...headers };
      },
    },
  });

  let userId: string | null = null;
  try {
    userId = (await getVerifiedClaims(supabase))?.sub ?? null;
  } catch {
    userId = null;
  }

  return {
    userId,
    applyCookies(res) {
      for (const c of pending) res.cookies.set(c.name, c.value, withAuthFlags(c.options));
      // ответы с cookie сессии нельзя кэшировать прокси/CDN
      for (const [k, v] of Object.entries(cacheHeaders)) res.headers.set(k, v);
      return res;
    },
  };
}
