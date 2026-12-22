import "server-only";
import { z } from "zod";
import { CHAT_FILE_RETENTION_DAYS, CHAT_VIDEO_RETENTION_DAYS } from "@/lib/domain/file-retention";
import { extForMime, MB, sanitizeFilename, sniffMime } from "@/lib/chat/media-types";
import { toPublicStorageUrl } from "../env";
import { errorFields, log } from "../log";
import { createAdminClient } from "../supabase/admin";

// Файлы внутреннего чата: приватное хранилище team-media, ссылки на 2 минуты выдаёт сервер после проверки прав.
// Тип — по содержимому (первым байтам), не по имени. Срок хранения — как у переписки с клиентами.

export const TEAM_MEDIA_BUCKET = "team-media";

/** Видео — до 40 МБ (предел хранилища на сервере), фото — до 15 МБ, голосовые — до 16 МБ, документы — до 25 МБ. */
export const TEAM_LIMITS = { video: 40 * MB, image: 15 * MB, audio: 16 * MB, document: 25 * MB } as const;
export const TEAM_UPLOAD_MAX = TEAM_LIMITS.video;

export type TeamMediaKindServer = keyof typeof TEAM_LIMITS;

const DOCS = new Set([
  "application/pdf",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

export function teamKindForMime(mime: string): TeamMediaKindServer | null {
  if (/^image\/(jpeg|png|gif|webp)$/.test(mime)) return "image";
  if (mime === "video/mp4" || mime === "video/3gpp") return "video";
  if (/^audio\/(ogg|mpeg|mp4|aac|amr)$/.test(mime)) return "audio";
  if (DOCS.has(mime)) return "document";
  return null;
}

export type PreparedTeamFile = { kind: TeamMediaKindServer; mime: string; size: number; name: string | null; ext: string };

/** Проверить файл: тип по содержимому и размер для этого типа. Ошибка — понятный текст для сотрудника. */
export function prepareTeamFile(bytes: Uint8Array, declaredMime: string | null, filename: string | null): PreparedTeamFile | { error: string } {
  if (bytes.byteLength === 0) return { error: "Файл пустой." };
  const mime = sniffMime(bytes, declaredMime);
  const kind = mime ? teamKindForMime(mime) : null;
  if (!mime || !kind) {
    return { error: "Такой файл отправить нельзя. Можно: фото (JPEG, PNG), видео MP4, голосовые, PDF, Word, Excel, текст." };
  }
  if (bytes.byteLength > TEAM_LIMITS[kind]) {
    return { error: kind === "video" ? "Видео больше 40 МБ — снимите покороче или отправьте ссылкой." : `Файл больше ${TEAM_LIMITS[kind] / MB} МБ — такой отправить нельзя.` };
  }
  return { kind, mime, size: bytes.byteLength, name: sanitizeFilename(filename), ext: extForMime(mime) };
}

export async function uploadTeamFile(path: string, bytes: Uint8Array, mime: string, requestId: string): Promise<boolean> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { error } = await admin.storage.from(TEAM_MEDIA_BUCKET).upload(path, bytes, { contentType: mime, upsert: false, cacheControl: "3600" });
  if (error) {
    log.error("team_media_upload_failed", { request_id: requestId, ...errorFields(error) });
    return false;
  }
  return true;
}

export async function removeTeamFiles(paths: string[], requestId: string): Promise<boolean> {
  if (!paths.length) return true;
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { error } = await admin.storage.from(TEAM_MEDIA_BUCKET).remove(paths);
  if (error) {
    log.error("team_media_remove_failed", { request_id: requestId, ...errorFields(error) });
    return false;
  }
  return true;
}

export async function readTeamFile(path: string, requestId: string): Promise<Uint8Array | null> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.storage.from(TEAM_MEDIA_BUCKET).download(path);
  if (error || !data) {
    log.error("team_media_read_failed", { request_id: requestId, ...errorFields(error) });
    return null;
  }
  return new Uint8Array(await data.arrayBuffer());
}

/** Подписанная ссылка на файл. download — отдать как вложение (не открывать в браузере). */
export async function signedTeamUrl(path: string, download: string | false, requestId: string, expiresInSec = 120): Promise<string | null> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.storage.from(TEAM_MEDIA_BUCKET).createSignedUrl(path, expiresInSec, download ? { download } : undefined);
  if (error || !data?.signedUrl) {
    log.error("team_media_sign_failed", { request_id: requestId, ...errorFields(error) });
    return null;
  }
  return toPublicStorageUrl(data.signedUrl);
}

/** Удаление файлов чата по сроку хранения (крон раз в 5 минут, вместе с файлами переписки клиентов). */
export async function purgeExpiredTeamFiles(opts: { limit?: number; requestId: string }): Promise<{ purged: number }> {
  const admin = createAdminClient({ actorId: null, actorKind: "cron", requestId: opts.requestId });
  const { data, error } = await admin.rpc("svc_team_file_retention_candidates", {
    p_video_days: CHAT_VIDEO_RETENTION_DAYS,
    p_other_days: CHAT_FILE_RETENTION_DAYS,
    p_limit: opts.limit ?? 200,
  });
  if (error) {
    log.error("team_retention_candidates_failed", { request_id: opts.requestId, ...errorFields(error) });
    return { purged: 0 };
  }
  const rows = z.array(z.object({ id: z.uuid(), storage_path: z.string() })).parse(data ?? []);
  if (!rows.length) return { purged: 0 };
  const done: string[] = [];
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    // уже удалённый файл ошибкой не считается — строка просто отмечается
    if (await removeTeamFiles(part.map((r) => r.storage_path), opts.requestId)) done.push(...part.map((r) => r.id));
  }
  if (!done.length) return { purged: 0 };
  const { data: marked, error: markErr } = await admin.rpc("svc_mark_team_files_expired", { p_ids: done });
  if (markErr) {
    log.error("team_retention_mark_failed", { request_id: opts.requestId, ...errorFields(markErr) });
    return { purged: 0 };
  }
  return { purged: z.number().int().parse(marked) };
}
