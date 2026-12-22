import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { extForMime, isAllowedMediaHost, mediaCapFor, sniffMime } from "@/lib/chat/media-types";
import { toPublicStorageUrl, waBridgeConfig, wazzupConfig } from "../env";
import { errorFields, log } from "../log";
import { createAdminClient, type AdminClient } from "../supabase/admin";

// Файлы из переписки: ссылка Wazzup (store.wazzup24.com) живёт неизвестно сколько, поэтому копируем файл к себе сразу.
// Файлы прямого подключения WhatsApp отдаёт мост на этом же сервере (по подписанной ссылке).
// Только хранилище Wazzup по https и мост на 127.0.0.1; редиректы — только внутри него; размер ограничен по ходу скачивания;
// тип — по содержимому; приватное хранилище. Ошибки — повтор позже (1 мин, 5 мин, 30 мин, 2 ч, 6 ч).

export const CHAT_MEDIA_BUCKET = "chat-media";

const claimedRow = z.object({
  message_id: z.uuid(),
  content_uri: z.string(),
  msg_type: z.string(),
  media_filename: z.string().nullable(),
  attempts: z.number().int(),
  channel_id: z.uuid(),
  created_at: z.string(),
});
type ClaimedRow = z.infer<typeof claimedRow>;

type Outcome =
  | { result: "stored"; path: string; mime: string; size: number }
  | { result: "retry" | "too_large" | "rejected" | "failed"; error: string; size?: number };

export function mediaPath(channelId: string, mime: string, now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `chat/${channelId}/${y}/${m}/${randomUUID()}.${extForMime(mime)}`;
}

/** Чтение потока с ограничением: размер из заголовков не считается доказательством. */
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

const DECLARED_MIME: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  vcf: "text/vcard",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  m4a: "audio/mp4",
};

/** Подсказка о типе для контейнеров (docx — это ZIP): по расширению имени файла, проверяется сигнатурой. */
function declaredFromName(filename: string | null): string | null {
  const ext = filename?.split(".").pop()?.toLowerCase();
  return ext ? (DECLARED_MIME[ext] ?? null) : null;
}

async function fetchAllowed(url: string, extraOrigins: (string | null)[]): Promise<Response | Outcome> {
  let current = url;
  // редиректы — только внутри хранилища Wazzup и не больше трёх
  for (let hop = 0; hop < 4; hop++) {
    if (!extraOrigins.some((o) => isAllowedMediaHost(current, o))) return { result: "rejected", error: hop ? "redirect_not_allowed" : "host_not_allowed" };
    let res: Response;
    try {
      res = await fetch(current, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(20_000) });
    } catch (err) {
      return { result: "retry", error: err instanceof Error && err.name === "TimeoutError" ? "download_timeout" : "download_failed" };
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      await res.body?.cancel();
      if (!next) return { result: "retry", error: "download_redirect" };
      current = new URL(next, current).toString();
      continue;
    }
    return res;
  }
  return { result: "retry", error: "too_many_redirects" };
}

async function downloadOne(admin: AdminClient, row: ClaimedRow): Promise<Outcome> {
  const cfg = wazzupConfig();
  const cap = mediaCapFor(row.msg_type, cfg.mediaMaxBytes);

  const got = await fetchAllowed(row.content_uri, [null, cfg.mockOrigin, waBridgeConfig()?.origin ?? null]);
  if (!(got instanceof Response)) {
    if (got.result === "rejected") log.warn("chat_media_host_rejected", { message_id: row.message_id, code: got.error });
    return got;
  }
  // 404/410 у Wazzup — файла больше нет: повтор не поможет, но дадим ему шанс (бывает временным);
  // 503 у моста — WhatsApp не отдал файл прямо сейчас (телефон не в сети), 413 — больше допустимого
  if (got.status === 413) {
    await got.body?.cancel();
    return { result: "too_large", error: "bridge_too_large" };
  }
  if (!got.ok) {
    await got.body?.cancel();
    return { result: "retry", error: `download_${got.status}` };
  }
  const declaredSize = Number(got.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredSize) && declaredSize > cap) {
    await got.body?.cancel();
    return { result: "too_large", error: "declared_too_large", size: declaredSize };
  }

  const bytes = await readLimited(got, cap);
  if (bytes === "too_large") return { result: "too_large", error: "too_large" };
  if (bytes.byteLength === 0) return { result: "retry", error: "empty" };

  const mime = sniffMime(bytes, declaredFromName(row.media_filename) ?? got.headers.get("content-type")) ?? "application/octet-stream";
  const path = mediaPath(row.channel_id, mime);
  const { error } = await admin.storage.from(CHAT_MEDIA_BUCKET).upload(path, bytes, { contentType: mime, upsert: false, cacheControl: "3600" });
  if (error) {
    log.error("chat_media_store_failed", { message_id: row.message_id, ...errorFields(error) });
    return { result: "retry", error: "store_failed" };
  }
  return { result: "stored", path, mime, size: bytes.byteLength };
}

/**
 * Скачать ожидающие файлы. ids — только эти сообщения (сразу после вебхука); без ids — очередь (крон).
 * budgetMs — сколько времени можно потратить (в after() и в кроне время ограничено).
 */
export async function processPendingMedia(opts: { ids?: string[]; limit?: number; budgetMs?: number; requestId: string }): Promise<{ stored: number; other: number }> {
  const admin = createAdminClient({ actorId: null, actorKind: opts.ids ? "webhook" : "cron", requestId: opts.requestId });
  const started = Date.now();
  const budget = opts.budgetMs ?? 25_000;
  const stats = { stored: 0, other: 0 };

  while (Date.now() - started < budget) {
    const { data, error } = await admin.rpc("svc_claim_chat_media", { p_ids: opts.ids ?? null, p_limit: Math.min(opts.limit ?? 5, 20), p_lease_s: 120 });
    if (error) {
      log.error("chat_media_claim_failed", { request_id: opts.requestId, ...errorFields(error) });
      break;
    }
    const rows = z.array(claimedRow).parse(data ?? []);
    if (rows.length === 0) break;

    for (const row of rows) {
      let outcome: Outcome;
      try {
        outcome = await downloadOne(admin, row);
      } catch (err) {
        log.error("chat_media_failed", { request_id: opts.requestId, message_id: row.message_id, ...errorFields(err) });
        outcome = { result: "retry", error: "exception" };
      }
      const { error: setErr } = await admin.rpc("svc_set_chat_media_result", {
        p_message_id: row.message_id,
        p_result: outcome.result,
        p_storage_path: outcome.result === "stored" ? outcome.path : null,
        p_mime: outcome.result === "stored" ? outcome.mime : null,
        p_size: outcome.result === "stored" ? outcome.size : (outcome.size ?? null),
        p_error: outcome.result === "stored" ? null : outcome.error,
      });
      if (setErr) log.error("chat_media_result_failed", { request_id: opts.requestId, message_id: row.message_id, ...errorFields(setErr) });
      if (outcome.result === "stored") stats.stored += 1;
      else {
        stats.other += 1;
        log.info("chat_media_not_stored", { request_id: opts.requestId, message_id: row.message_id, result: outcome.result, code: outcome.error });
      }
    }
    // для конкретных сообщений — один проход: остальное доделает крон
    if (opts.ids) break;
  }
  return stats;
}

/** Байты файла переписки — для голосовых (волна и проигрывание в CRM). */
export async function readChatMedia(path: string, requestId: string): Promise<Uint8Array | null> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.storage.from(CHAT_MEDIA_BUCKET).download(path);
  if (error || !data) {
    log.error("chat_media_read_failed", { request_id: requestId, ...errorFields(error) });
    return null;
  }
  return new Uint8Array(await data.arrayBuffer());
}

/** Подписанная ссылка на файл. download — отдать как вложение (не открывать в браузере). */
export async function signedMediaUrl(path: string, download: string | false, requestId: string, expiresInSec = 120): Promise<string | null> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.storage.from(CHAT_MEDIA_BUCKET).createSignedUrl(path, expiresInSec, download ? { download } : undefined);
  if (error || !data?.signedUrl) {
    log.error("chat_media_sign_failed", { request_id: requestId, ...errorFields(error) });
    return null;
  }
  return toPublicStorageUrl(data.signedUrl);
}
