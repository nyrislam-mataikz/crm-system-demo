import "server-only";
import { z } from "zod";
import { UUID_RE } from "@/lib/wazzup/schema";
import { waBridgeConfig } from "../env";
import { errorFields, log } from "../log";

// Запросы к мосту WhatsApp (wa-bridge) на этом же сервере: состояние и QR-код, отправка, отключение.
// Секрет — в заголовке; в ответах и логах секрет и содержимое сообщений не появляются.

export type WaStatus = {
  state: "starting" | "qr" | "connecting" | "open" | "closed" | "logged_out" | "replaced";
  qr: string | null;
  qrAt: string | null;
  me: { phone: string; name: string | null } | null;
  connectedAt: string | null;
  lastEventAt: string | null;
  lastDisconnect: { code: number | null; at: string } | null;
  history: { messages: number; batches: number; done: boolean };
  outbox: { pending: number; lastDeliveredAt: string | null; lastError: string | null };
  /** Входящие за последний час: не расшифровано / прочитано (null — старая версия моста). */
  decrypt: { failed1h: number; ok1h: number } | null;
};

const statusSchema = z.looseObject({
  state: z.enum(["starting", "qr", "connecting", "open", "closed", "logged_out", "replaced"]),
  qr: z.string().max(200_000).nullable().optional(),
  qr_at: z.string().nullable().optional(),
  me: z.object({ phone: z.string(), name: z.string().nullable() }).nullable().optional(),
  connected_at: z.string().nullable().optional(),
  last_event_at: z.string().nullable().optional(),
  last_disconnect: z.object({ code: z.number().nullable(), at: z.string() }).nullable().optional(),
  history: z.object({ messages: z.number(), batches: z.number(), done: z.boolean() }).optional(),
  outbox: z.object({ pending: z.number(), last_delivered_at: z.string().nullable(), last_error: z.string().nullable() }).optional(),
  decrypt: z.object({ failed_1h: z.number(), ok_1h: z.number() }).optional(),
});

export type WaSendResult =
  | { ok: true; externalId: string }
  | {
      ok: false;
      code: string | null;
      message: string | null;
      /** Неизвестно, ушло ли сообщение (таймаут, обрыв, сбой моста) — повтор может дать клиенту дубль. */
      uncertain: boolean;
      status: number;
    };

type Call = { path: "/status" | "/send" | "/logout" | "/reconnect"; method: "GET" | "POST"; json?: unknown; timeoutMs: number };

async function call(c: Call): Promise<{ status: number; body: unknown } | { failed: true; timeout: boolean }> {
  const cfg = waBridgeConfig();
  if (!cfg) return { failed: true, timeout: false };
  try {
    const res = await fetch(`${cfg.origin}${c.path}`, {
      method: c.method,
      headers: { Authorization: `Bearer ${cfg.secret}`, Accept: "application/json", ...(c.json !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: c.json !== undefined ? JSON.stringify(c.json) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(c.timeoutMs),
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: res.status, body };
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    log.warn("wa_bridge_unreachable", { path: c.path, timeout, ...errorFields(err) });
    return { failed: true, timeout };
  }
}

/** Мост настроен на сервере (есть секрет). */
export function waBridgeEnabled(): boolean {
  return waBridgeConfig() !== null;
}

export async function waStatus(): Promise<WaStatus | null> {
  const r = await call({ path: "/status", method: "GET", timeoutMs: 5000 });
  if ("failed" in r || r.status !== 200) return null;
  const p = statusSchema.safeParse(r.body);
  if (!p.success) return null;
  const s = p.data;
  return {
    state: s.state,
    qr: s.qr ?? null,
    qrAt: s.qr_at ?? null,
    me: s.me ?? null,
    connectedAt: s.connected_at ?? null,
    lastEventAt: s.last_event_at ?? null,
    lastDisconnect: s.last_disconnect ?? null,
    history: s.history ?? { messages: 0, batches: 0, done: false },
    outbox: s.outbox ? { pending: s.outbox.pending, lastDeliveredAt: s.outbox.last_delivered_at, lastError: s.outbox.last_error } : { pending: 0, lastDeliveredAt: null, lastError: null },
    decrypt: s.decrypt ? { failed1h: s.decrypt.failed_1h, ok1h: s.decrypt.ok_1h } : null,
  };
}

export async function waSend(
  req: { chat_id: string; type: "text" | "image" | "video" | "audio" | "document"; text?: string; media?: { url: string; mime: string; filename: string | null }; quoted_id?: string | null },
  requestId: string,
): Promise<WaSendResult> {
  const r = await call({ path: "/send", method: "POST", json: req, timeoutMs: 90_000 });
  if ("failed" in r) return { ok: false, code: r.timeout ? "timeout" : "unreachable", message: null, uncertain: r.timeout, status: 0 };
  const body = (r.body ?? {}) as { external_id?: unknown; error?: unknown; message?: unknown };
  if (r.status === 200 && typeof body.external_id === "string" && UUID_RE.test(body.external_id)) return { ok: true, externalId: body.external_id.toLowerCase() };
  const code = typeof body.error === "string" ? body.error.slice(0, 64) : null;
  log.warn("wa_send_error", { request_id: requestId, status: r.status, code: code ?? undefined });
  return { ok: false, code, message: typeof body.message === "string" ? body.message.slice(0, 300) : null, uncertain: r.status >= 500 && r.status !== 503, status: r.status };
}

export async function waLogout(): Promise<boolean> {
  const r = await call({ path: "/logout", method: "POST", timeoutMs: 30_000 });
  return !("failed" in r) && r.status === 200;
}

export async function waReconnect(): Promise<boolean> {
  const r = await call({ path: "/reconnect", method: "POST", timeoutMs: 10_000 });
  return !("failed" in r) && r.status === 200;
}
