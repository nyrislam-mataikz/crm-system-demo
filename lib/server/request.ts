import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { headers } from "next/headers";
import { coreEnv, waOrigin } from "./env";

/** Сравнение секретов за постоянное время (длина тоже не утекает: сравниваем хеши). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S{1,512})$/i.exec(h);
  return m?.[1] ?? null;
}

/** IP клиента — только из заголовка, который ставит НАШ прокси (первое значение). */
export async function getClientIp(): Promise<string | null> {
  const h = await headers();
  const raw = h.get(coreEnv().TRUSTED_IP_HEADER);
  const first = raw?.split(",")[0]?.trim() ?? "";
  return /^[0-9a-fA-F:.]{3,45}$/.test(first) ? first : null;
}

export async function getUserAgent(): Promise<string | null> {
  const h = await headers();
  return h.get("user-agent")?.slice(0, 300) ?? null;
}

export async function getRequestId(): Promise<string> {
  const h = await headers();
  const id = h.get("x-request-id");
  return id && /^[0-9a-f-]{36}$/.test(id) ? id : crypto.randomUUID();
}

/** Свои адреса: CRM и раздел WhatsApp (wa.demo-crm.example) — страницы обоих обращаются к одному API. */
export function ownOrigins(): string[] {
  return [new URL(coreEnv().APP_ORIGIN).origin, waOrigin()].filter((o): o is string => Boolean(o));
}

/** Для POST-маршрутов с cookie-сессией (Server Actions проверяют Origin сами): запрос только со своей страницы. */
export function assertSameOrigin(req: Request): void {
  const origin = req.headers.get("origin");
  if (!origin || !ownOrigins().includes(origin)) {
    throw new Response("forbidden", { status: 403 });
  }
}
