import { randomUUID } from "node:crypto";
import { z } from "zod";
import { OUTBOUND_FILE_MAX_BYTES } from "@/lib/chat/limits";
import { extForMime, outboundKindFor, sanitizeFilename, sniffMime } from "@/lib/chat/media-types";
import { apiError, BodyTooLargeError, jsonNoStore, readBodyCapped } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { CHAT_MEDIA_BUCKET } from "@/lib/server/chat/media";
import { getFolder } from "@/lib/server/dal/library";
import { AppError, mapDbError, notFound } from "@/lib/server/errors";
import { errorFields, log } from "@/lib/server/log";
import { rateLimit, rlKey } from "@/lib/server/rate-limit";
import { assertSameOrigin, getRequestId } from "@/lib/server/request";
import { createAdminClient } from "@/lib/server/supabase/admin";

// Загрузка в раздел «Файлы»: по одному файлу. Файл идёт через сервер: тип — по содержимому (только то, что можно
// отправить клиенту: фото JPG/PNG, видео MP4, PDF и документы), размер — до 10 МБ (больше Wazzup не примет).
// Защита от подделки запроса с чужого сайта — проверка Origin.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = OUTBOUND_FILE_MAX_BYTES + 64 * 1024;

export async function POST(req: Request) {
  const requestId = await getRequestId();
  try {
    assertSameOrigin(req);
    const user = await requireActor(["admin", "manager"]);
    await rateLimit(rlKey("library_upload", user.id), 60, 600, requestId);

    let raw: Uint8Array;
    try {
      raw = await readBodyCapped(req, MAX_BODY);
    } catch (err) {
      if (err instanceof BodyTooLargeError) throw new AppError("invalid", "Файл больше 10 МБ — такой клиенту не отправить. Сожмите видео или фото.");
      throw err;
    }
    const contentType = req.headers.get("content-type") ?? "";
    if (!contentType.startsWith("multipart/form-data")) throw new AppError("invalid", "Проверьте файл.");
    const form = await new Request("http://upload.local/", { method: "POST", body: raw as BodyInit, headers: { "content-type": contentType } }).formData();

    const folderId = z.uuid().safeParse(form.get("folderId"));
    if (!folderId.success) throw notFound();
    // папку сотрудник видит (не удалена) — иначе 404
    const folder = await getFolder(user, folderId.data);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new AppError("invalid", "Выберите файл.");
    if (file.size > OUTBOUND_FILE_MAX_BYTES) throw new AppError("invalid", "Файл больше 10 МБ — такой клиенту не отправить.");

    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = sniffMime(bytes, file.type || null);
    const kind = mime ? outboundKindFor(mime) : null;
    if (!mime || !kind) throw new AppError("invalid", "Такой файл не подходит. Можно: фото JPG/PNG, видео MP4, PDF, Word, Excel.");

    const id = randomUUID();
    const path = `library/${folder.id}/${id}.${extForMime(mime)}`;
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error: upErr } = await admin.storage.from(CHAT_MEDIA_BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
    if (upErr) {
      log.error("library_store_failed", { request_id: requestId, ...errorFields(upErr) });
      throw new AppError("internal", "Не удалось сохранить файл. Попробуйте ещё раз.");
    }
    const { error } = await admin.from("library_files").insert({
      id,
      folder_id: folder.id,
      storage_path: path,
      mime,
      kind,
      size_bytes: bytes.byteLength,
      filename: sanitizeFilename(file.name),
      created_by: user.id,
    });
    if (error) {
      await admin.storage.from(CHAT_MEDIA_BUCKET).remove([path]);
      throw mapDbError(error);
    }
    return jsonNoStore({ id });
  } catch (err) {
    return apiError(err, requestId, "files.upload");
  }
}
