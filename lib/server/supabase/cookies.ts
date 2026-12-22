import "server-only";
import type { CookieOptions } from "@supabase/ssr";
import { isProd } from "../env";

// Флаги cookie сессии навязываем всегда: JS страницы не видит токены, cookie живёт только на нашем домене.
export const AUTH_COOKIE_FLAGS = {
  httpOnly: true,
  secure: isProd,
  sameSite: "lax",
  path: "/",
} as const satisfies CookieOptions;

export function withAuthFlags(options: CookieOptions | undefined): CookieOptions {
  // domain не задаём: cookie host-only
  const rest: CookieOptions = { ...options };
  delete rest.domain;
  return { ...rest, ...AUTH_COOKIE_FLAGS };
}
