import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sipuniConfig, toPublicStorageUrl } from "../env";
import { errorFields, log } from "../log";
import { createAdminClient, type AdminClient } from "../supabase/admin";

// Записи разговоров: ссылка Sipuni (в ней ключ доступа к файлу) → копия в приватном хранилище call-recordings.
// Только хост Sipuni и только https; редиректы — только внутри него; размер ограничен по ходу скачивания;
// тип — по содержимому (mp3, wav, ogg). Запись у АТС появляется не сразу — повтор позже.

export const CALL_RECORDINGS_BUCKET = "call-recordings";
const MAX_BYTES = 40 * 1024 * 1024;

const claimedRow = z.object({ call_id: z.uuid(), record_link: z.string(), attempts: z.number().int(), ended_at: z.string().nullable() });
type ClaimedRow = z.infer<typeof claimedRow>;

type Outcome =
  | { result: "stored"; path: string; mime: string; size: number }
  | { result: "retry" | "too_large" | "rejected" | "failed"; error: string; size?: number };

/** Ссылки на записи — только с серверов Sipuni (в разработке — с имитатора). */
export function isAllowedRecordingHost(url: string, mockOrigin: string | null): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  if (u.protocol === "https:" && (u.port === "" || u.port === "443") && (u.hostname === "sipuni.com" || u.hostname.endsWith(".sipuni.com"))) return true;
  return Boolean(mockOrigin && u.origin === mockOrigin);
}

/** Тип записи по первым байтам. */
export function sniffAudio(bytes: Uint8Array): { mime: string; ext: "mp3" | "wav" | "ogg" } | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, Math.min(to, bytes.length)));
  if (ascii(0, 3) === "ID3" || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) return { mime: "audio/mpeg", ext: "mp3" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return { mime: "audio/wav", ext: "wav" };
  if (ascii(0, 4) === "OggS") return { mime: "audio/ogg", ext: "ogg" };
  return null;
}

async function readLimited(res: Response, max: number): Promise<Uint8Array | "too_large"> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return "too_large";
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

async function downloadOne(admin: AdminClient, row: ClaimedRow): Promise<Outcome> {
  const { mockOrigin } = sipuniConfig();
  let url = row.record_link;
  let res: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    if (!isAllowedRecordingHost(url, mockOrigin)) {
      log.warn("call_recording_host_rejected", { call_id: row.call_id });
      return { result: "rejected", error: hop ? "redirect_not_allowed" : "host_not_allowed" };
    }
    try {
      res = await fetch(url, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      return { result: "retry", error: err instanceof Error && err.name === "TimeoutError" ? "download_timeout" : "download_failed" };
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      await res.body?.cancel();
      if (!next) return { result: "retry", error: "download_redirect" };
      url = new URL(next, url).toString();
      res = null;
      continue;
    }
    break;
  }
  if (!res) return { result: "retry", error: "too_many_redirects" };
  if (!res.ok) {
    await res.body?.cancel();
    return { result: "retry", error: `download_${res.status}` };
  }
  const bytes = await readLimited(res, MAX_BYTES);
  if (bytes === "too_large") return { result: "too_large", error: "too_large" };
  // запись ещё не готова — АТС отвечает пустым телом или текстом
  const audio = bytes.byteLength > 0 ? sniffAudio(bytes) : null;
  if (!audio) return { result: "retry", error: bytes.byteLength ? "not_audio" : "empty" };

  const now = new Date();
  const path = `calls/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${randomUUID()}.${audio.ext}`;
  const { error } = await admin.storage.from(CALL_RECORDINGS_BUCKET).upload(path, bytes, { contentType: audio.mime, upsert: false, cacheControl: "3600" });
  if (error) {
    log.error("call_recording_store_failed", { call_id: row.call_id, ...errorFields(error) });
    return { result: "retry", error: "store_failed" };
  }
  return { result: "stored", path, mime: audio.mime, size: bytes.byteLength };
}

/** Скачать ожидающие записи. ids — только эти звонки (сразу после завершения); без ids — очередь (крон). */
export async function processPendingRecordings(opts: { ids?: string[]; limit?: number; budgetMs?: number; requestId: string }): Promise<{ stored: number; other: number }> {
  const admin = createAdminClient({ actorId: null, actorKind: opts.ids ? "webhook" : "cron", requestId: opts.requestId });
  const started = Date.now();
  const budget = opts.budgetMs ?? 25_000;
  const stats = { stored: 0, other: 0 };

  while (Date.now() - started < budget) {
    const { data, error } = await admin.rpc("svc_claim_call_recordings", { p_ids: opts.ids ?? null, p_limit: Math.min(opts.limit ?? 5, 20), p_lease_s: 180 });
    if (error) {
      log.error("call_recording_claim_failed", { request_id: opts.requestId, ...errorFields(error) });
      break;
    }
    const rows = z.array(claimedRow).parse(data ?? []);
    if (rows.length === 0) break;
    for (const row of rows) {
      let outcome: Outcome;
      try {
        outcome = await downloadOne(admin, row);
      } catch (err) {
        log.error("call_recording_failed", { request_id: opts.requestId, call_id: row.call_id, ...errorFields(err) });
        outcome = { result: "retry", error: "exception" };
      }
      const { error: setErr } = await admin.rpc("svc_set_call_recording_result", {
        p_call_id: row.call_id,
        p_result: outcome.result,
        p_path: outcome.result === "stored" ? outcome.path : null,
        p_mime: outcome.result === "stored" ? outcome.mime : null,
        p_size: outcome.result === "stored" ? outcome.size : (outcome.size ?? null),
        p_error: outcome.result === "stored" ? null : outcome.error,
      });
      if (setErr) log.error("call_recording_result_failed", { request_id: opts.requestId, call_id: row.call_id, ...errorFields(setErr) });
      if (outcome.result === "stored") stats.stored += 1;
      else stats.other += 1;
    }
    if (opts.ids) break;
  }
  return stats;
}

/** Подписанная ссылка на запись на 2 минуты. download — отдать файлом. */
export async function signedRecordingUrl(path: string, download: string | false, requestId: string): Promise<string | null> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.storage.from(CALL_RECORDINGS_BUCKET).createSignedUrl(path, 120, download ? { download } : undefined);
  if (error || !data?.signedUrl) {
    log.error("call_recording_sign_failed", { request_id: requestId, ...errorFields(error) });
    return null;
  }
  return toPublicStorageUrl(data.signedUrl);
}
