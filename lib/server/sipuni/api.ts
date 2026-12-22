import "server-only";
import { sipuniHash } from "@/lib/sipuni/events";
import { sipuniConfig } from "../env";
import { errorFields, log } from "../log";

// Запросы к API Sipuni: фиксированный хост (в разработке — локальный имитатор), POST формой, подпись md5 по параметрам
// в порядке документации, таймаут, без редиректов, ответ ограничен по размеру. Ключ и номера клиентов в лог не пишем.

export type SipuniResult = { ok: true; status: number; body: string } | { ok: false; status: number; timeout: boolean; notConfigured: boolean; body: string | null };

type Path = "callback/call_number" | "statistic/operators";

const MAX_RESPONSE_BYTES = 1024 * 1024;

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("sipuni_response_too_large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * params — пары [имя, значение] в порядке, в котором Sipuni считает подпись (по документации — по алфавиту, user последним
 * среди совпадающих). user добавляется здесь, подпись — тоже.
 */
export async function sipuniCall(opts: { op: string; path: Path; params: [string, string][]; timeoutMs?: number }): Promise<SipuniResult> {
  const cfg = sipuniConfig();
  if (!cfg.user || !cfg.secret) return { ok: false, status: 0, timeout: false, notConfigured: true, body: null };
  const params: [string, string][] = [...opts.params, ["user", cfg.user]];
  const form = new URLSearchParams(params);
  form.set("hash", sipuniHash(params.map(([, v]) => v), cfg.secret));

  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(`${cfg.apiOrigin}/api/${opts.path}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    log.warn("sipuni_request_failed", { op: opts.op, timeout, ms: Date.now() - started, ...errorFields(err) });
    return { ok: false, status: 0, timeout, notConfigured: false, body: null };
  }
  let body: string;
  try {
    body = await readCapped(res);
  } catch (err) {
    log.warn("sipuni_response_unreadable", { op: opts.op, status: res.status, ...errorFields(err) });
    return { ok: false, status: res.status, timeout: false, notConfigured: false, body: null };
  }
  if (!res.ok) {
    log.warn("sipuni_error", { op: opts.op, status: res.status, ms: Date.now() - started });
    return { ok: false, status: res.status, timeout: false, notConfigured: false, body };
  }
  return { ok: true, status: res.status, body };
}
