import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sanitizeFilename } from "@/lib/chat/media-types";
import { DEAL_FILE_MAX_BYTES, DEAL_FILE_NOTE_MAX, dealFileExt, dealFileMime, type DealFileDTO } from "@/lib/domain/deal-files";

export type { DealFileDTO };
import type { SessionUser } from "./auth";
import { assertDealAccess, assertMeasurementAccess, assertStaff } from "./authz";
import { toPublicStorageUrl } from "./env";
import { AppError, mapDbError } from "./errors";
import { errorFields, log } from "./log";
import { createAdminClient } from "./supabase/admin";
import { createUserClient } from "./supabase/user";

// Файлы сделки: приватное хранилище, файл идёт через сервер (тип — по содержимому, размер — по ходу чтения),
// открывается по ссылке на 2 минуты после проверки прав (RLS: файл виден → можно открыть).

export const DEAL_FILES_BUCKET = "deal-files";


const fileRow = z.object({
  id: z.uuid(),
  kind: z.enum(["upload", "receipt", "contract", "door", "quote"]),
  payment_id: z.uuid().nullable(),
  mime: z.string(),
  size_bytes: z.number().int(),
  filename: z.string().nullable(),
  note: z.string().nullable(),
  uploaded_by: z.uuid(),
  created_at: z.string(),
  version: z.number().int(),
  uploader: z.object({ full_name: z.string() }).nullable(),
});

const FILE_SELECT = "id, kind, payment_id, mime, size_bytes, filename, note, uploaded_by, created_at, version, uploader:profiles!deal_files_uploaded_by_fkey(full_name)";

function toDTO(r: z.infer<typeof fileRow>): DealFileDTO {
  return {
    id: r.id,
    kind: r.kind,
    paymentId: r.payment_id,
    mime: r.mime,
    size: r.size_bytes,
    filename: r.filename,
    note: r.note,
    uploadedBy: r.uploaded_by,
    uploaderName: r.uploader?.full_name ?? null,
    createdAt: r.created_at,
    version: r.version,
  };
}

export async function listDealFiles(user: SessionUser, dealId: string): Promise<DealFileDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db.from("deal_files").select(FILE_SELECT).eq("deal_id", dealId).order("created_at", { ascending: false }).limit(200);
  if (error) throw mapDbError(error);
  return z.array(fileRow).parse(data ?? []).map(toDTO);
}

/** Файл, который пользователь видит (RLS), с путём в хранилище — только для сервера. */
export async function getDealFileForUser(_user: SessionUser, id: string): Promise<{ path: string; mime: string; filename: string | null } | null> {
  // кто что видит, решает RLS: сотрудники — файлы видимых сделок, замерщик — файлы дверей своего замера
  const db = await createUserClient();
  const { data, error } = await db.from("deal_files").select("storage_path, mime, filename").eq("id", id).maybeSingle();
  if (error) throw mapDbError(error);
  const row = z.object({ storage_path: z.string(), mime: z.string(), filename: z.string().nullable() }).safeParse(data);
  return row.success ? { path: row.data.storage_path, mime: row.data.mime, filename: row.data.filename } : null;
}

/** PDF для предпросмотра в CRM: байты через сервер (тот же сайт), чтобы просмотрщик не зависел от правил хранилища. */
export async function readDealPdf(path: string, requestId: string): Promise<Uint8Array | null> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.storage.from(DEAL_FILES_BUCKET).download(path);
  if (error || !data) {
    log.error("deal_file_read_failed", { request_id: requestId, ...errorFields(error) });
    return null;
  }
  return new Uint8Array(await data.arrayBuffer());
}

export async function signedDealFileUrl(path: string, download: string | false, requestId: string): Promise<string | null> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.storage.from(DEAL_FILES_BUCKET).createSignedUrl(path, 120, download ? { download } : undefined);
  if (error || !data?.signedUrl) {
    log.error("deal_file_sign_failed", { request_id: requestId, ...errorFields(error) });
    return null;
  }
  return toPublicStorageUrl(data.signedUrl);
}

/** Подпись по желанию: пустая — null. */
export function cleanNote(raw: string | null | undefined): string | null {
  const note = (raw ?? "").toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if (!note) return null;
  if (note.length > DEAL_FILE_NOTE_MAX) throw new AppError("invalid", `Примечание — до ${DEAL_FILE_NOTE_MAX} символов.`);
  return note;
}

export async function uploadDealFile(
  user: SessionUser,
  input: {
    dealId: string;
    bytes: Uint8Array;
    declaredMime: string | null;
    filename: string | null;
    note: string | null;
    /** чек к оплате или договор (с суммами) — только тому, кто видит деньги и ведёт сделку; КП — файл составленного КП */
    kind?: "upload" | "receipt" | "contract" | "quote";
    paymentId?: string | null;
  },
  requestId: string,
): Promise<DealFileDTO> {
  const kind = input.kind ?? "upload";
  const deal = await assertDealAccess(user, input.dealId, kind === "upload" ? "upload" : "edit_money");
  if ((kind === "receipt") !== Boolean(input.paymentId)) throw new AppError("invalid", "Чек прикрепляется к оплате.");
  const note = cleanNote(input.note);
  if (input.bytes.byteLength === 0) throw new AppError("invalid", "Файл пустой.");
  if (input.bytes.byteLength > DEAL_FILE_MAX_BYTES) throw new AppError("invalid", "Файл больше 20 МБ.");

  const mime = dealFileMime(input.bytes, input.declaredMime);
  const now = new Date();
  const path = `deal/${deal.id}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${randomUUID()}.${dealFileExt(mime)}`;

  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
  const { error: upErr } = await admin.storage.from(DEAL_FILES_BUCKET).upload(path, input.bytes, { contentType: mime, upsert: false });
  if (upErr) {
    log.error("deal_file_store_failed", { request_id: requestId, ...errorFields(upErr) });
    throw new AppError("internal", "Не удалось сохранить файл. Попробуйте ещё раз.");
  }

  const { data, error } = await admin
    .from("deal_files")
    .insert({
      deal_id: deal.id,
      storage_path: path,
      mime,
      size_bytes: input.bytes.byteLength,
      filename: sanitizeFilename(input.filename)?.slice(0, 200) ?? null,
      note,
      kind,
      payment_id: kind === "receipt" ? input.paymentId : null,
      uploaded_by: user.id,
    })
    .select(FILE_SELECT)
    .single();
  if (error) {
    await admin.storage.from(DEAL_FILES_BUCKET).remove([path]);
    throw mapDbError(error);
  }
  return toDTO(fileRow.parse(data));
}

/** Откат только что загруженного файла (запись не состоялась): убираем из списка и из хранилища. */
export async function discardUploadedFile(user: SessionUser, fileId: string, requestId: string): Promise<void> {
  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
  const { data, error } = await admin
    .from("deal_files")
    .update({ deleted_at: new Date().toISOString(), deleted_by: user.id })
    .eq("id", fileId)
    .eq("uploaded_by", user.id)
    .is("deleted_at", null)
    .select("storage_path")
    .maybeSingle();
  if (error || !data) {
    log.error("deal_file_discard_failed", { request_id: requestId, ...errorFields(error) });
    return;
  }
  const { error: rmErr } = await admin.storage.from(DEAL_FILES_BUCKET).remove([String((data as { storage_path: string }).storage_path)]);
  if (rmErr) log.error("deal_file_discard_storage_failed", { request_id: requestId, ...errorFields(rmErr) });
}

/** Файл двери в бланке замера (DTO для бланка: что показать в карточке двери). */
export type DoorFileDTO = { id: string; mime: string; filename: string | null; size: number };

/**
 * Фото или файл к двери в бланке замера: загружает замерщик своего назначенного замера или сотрудник, ведущий замер.
 * Это файл сделки с пометкой «дверь замера» — в сделке он тоже виден (раздел «Файлы»), а в двери хранится его id.
 */
export async function uploadDoorFile(
  user: SessionUser,
  input: { measurementId: string; bytes: Uint8Array; declaredMime: string | null; filename: string | null },
  requestId: string,
): Promise<DoorFileDTO> {
  const m = await assertMeasurementAccess(user, input.measurementId, "upload");
  if (input.bytes.byteLength === 0) throw new AppError("invalid", "Файл пустой.");
  if (input.bytes.byteLength > DEAL_FILE_MAX_BYTES) throw new AppError("invalid", "Файл больше 20 МБ.");
  const mime = dealFileMime(input.bytes, input.declaredMime);
  const path = `deal/${m.dealId}/measurement/${m.id}/${randomUUID()}.${dealFileExt(mime)}`;
  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
  const { error: upErr } = await admin.storage.from(DEAL_FILES_BUCKET).upload(path, input.bytes, { contentType: mime, upsert: false });
  if (upErr) {
    log.error("door_file_store_failed", { request_id: requestId, ...errorFields(upErr) });
    throw new AppError("internal", "Не удалось сохранить файл. Попробуйте ещё раз.");
  }
  const filename = sanitizeFilename(input.filename)?.slice(0, 200) ?? null;
  const { data, error } = await admin
    .from("deal_files")
    .insert({ deal_id: m.dealId, measurement_id: m.id, kind: "door", storage_path: path, mime, size_bytes: input.bytes.byteLength, filename, uploaded_by: user.id })
    .select("id")
    .single();
  if (error) {
    await admin.storage.from(DEAL_FILES_BUCKET).remove([path]);
    throw mapDbError(error);
  }
  return { id: z.object({ id: z.uuid() }).parse(data).id, mime, filename, size: input.bytes.byteLength };
}

/** Файлы дверей замера, которые видит пользователь (RLS). */
export async function listDoorFiles(measurementId: string): Promise<DoorFileDTO[]> {
  const db = await createUserClient();
  const { data, error } = await db
    .from("deal_files")
    .select("id, mime, filename, size_bytes")
    .eq("measurement_id", measurementId)
    .eq("kind", "door")
    .order("created_at")
    .limit(1000);
  if (error) throw mapDbError(error);
  return z
    .array(z.object({ id: z.uuid(), mime: z.string(), filename: z.string().nullable(), size_bytes: z.number().int() }))
    .parse(data ?? [])
    .map((r) => ({ id: r.id, mime: r.mime, filename: r.filename, size: r.size_bytes }));
}

/**
 * Двери бланка ссылаются только на файлы этого замера: удалённые из сделки и чужие id убираются (а не роняют
 * сохранение — иначе замерщик не смог бы сохранить бланк, если файл удалили в CRM).
 */
export async function keepOwnDoorFiles<D extends { files: string[] }>(measurementId: string, doors: D[], requestId: string): Promise<D[]> {
  const ids = [...new Set(doors.flatMap((d) => d.files))];
  if (!ids.length) return doors;
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.from("deal_files").select("id").in("id", ids).eq("measurement_id", measurementId).eq("kind", "door").is("deleted_at", null);
  if (error) throw mapDbError(error);
  const own = new Set(z.array(z.object({ id: z.uuid() })).parse(data ?? []).map((r) => r.id));
  return doors.map((d) => ({ ...d, files: d.files.filter((id) => own.has(id)) }));
}
