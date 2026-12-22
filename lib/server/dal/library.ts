import "server-only";
import { z } from "zod";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { CHAT_MEDIA_BUCKET } from "../chat/media";
import { toPublicStorageUrl } from "../env";
import { mapDbError, notFound } from "../errors";
import { errorFields, log } from "../log";
import { createAdminClient } from "../supabase/admin";
import { createUserClient } from "../supabase/user";

// Раздел «Файлы»: папки с фото и видео для клиентов. Читается от имени сотрудника (RLS: руководитель и менеджеры,
// без удалённых). canEdit — автор или руководитель (переименовать, удалить).

export type LibraryKind = "image" | "video" | "audio" | "document";
export type LibraryFolderDTO = { id: string; name: string; count: number; canEdit: boolean; version: number };
export type LibraryFileDTO = {
  id: string;
  folderId: string;
  kind: LibraryKind;
  mime: string;
  filename: string | null;
  size: number;
  /** подписанная ссылка на просмотр (фото, видео) — на 10 минут */
  url: string | null;
  canEdit: boolean;
  version: number;
};

const folderRow = z.object({
  id: z.uuid(),
  name: z.string(),
  created_by: z.uuid(),
  version: z.number().int(),
  files: z.array(z.object({ count: z.number() })),
});
const fileRow = z.object({
  id: z.uuid(),
  folder_id: z.uuid(),
  kind: z.enum(["image", "video", "audio", "document"]),
  mime: z.string(),
  filename: z.string().nullable(),
  size_bytes: z.number().int(),
  storage_path: z.string(),
  created_by: z.uuid(),
  version: z.number().int(),
});
export type LibraryFileRow = z.infer<typeof fileRow>;

const canEdit = (user: SessionUser, createdBy: string) => user.role === "admin" || createdBy === user.id;

export async function listFolders(user: SessionUser): Promise<LibraryFolderDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  // счётчик через RLS тоже без удалённых файлов
  const { data, error } = await db.from("file_folders").select("id, name, created_by, version, files:library_files(count)").order("name").limit(200);
  if (error) throw mapDbError(error);
  return z
    .array(folderRow)
    .parse(data ?? [])
    .map((f) => ({ id: f.id, name: f.name, count: f.files[0]?.count ?? 0, canEdit: canEdit(user, f.created_by), version: f.version }));
}

/** Подписанные ссылки пачкой — один запрос к хранилищу на папку. */
async function signMany(paths: string[], requestId: string, expiresInSec = 600): Promise<Map<string, string>> {
  if (!paths.length) return new Map();
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.storage.from(CHAT_MEDIA_BUCKET).createSignedUrls(paths, expiresInSec);
  if (error || !data) {
    log.error("library_sign_failed", { request_id: requestId, ...errorFields(error) });
    return new Map();
  }
  const out = new Map<string, string>();
  for (const d of data) if (d.path && d.signedUrl) out.set(d.path, toPublicStorageUrl(d.signedUrl));
  return out;
}

export async function listFolderFiles(user: SessionUser, folderId: string | null, requestId: string): Promise<LibraryFileDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  let q = db
    .from("library_files")
    .select("id, folder_id, kind, mime, filename, size_bytes, storage_path, created_by, version")
    .order("created_at")
    .limit(500);
  if (folderId) q = q.eq("folder_id", folderId);
  const { data, error } = await q;
  if (error) throw mapDbError(error);
  const rows = z.array(fileRow).parse(data ?? []);
  const urls = await signMany(
    rows.filter((r) => r.kind === "image" || r.kind === "video").map((r) => r.storage_path),
    requestId,
  );
  return rows.map((r) => ({
    id: r.id,
    folderId: r.folder_id,
    kind: r.kind,
    mime: r.mime,
    filename: r.filename,
    size: r.size_bytes,
    url: urls.get(r.storage_path) ?? null,
    canEdit: canEdit(user, r.created_by),
    version: r.version,
  }));
}

/** Файл раздела, который сотрудник видит (иначе 404). */
export async function getLibraryFile(user: SessionUser, id: string): Promise<LibraryFileRow> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db
    .from("library_files")
    .select("id, folder_id, kind, mime, filename, size_bytes, storage_path, created_by, version")
    .eq("id", id)
    .maybeSingle();
  if (error) throw mapDbError(error);
  const r = fileRow.safeParse(data);
  if (!r.success) throw notFound();
  return r.data;
}

/** Папка, которую сотрудник видит (иначе 404). */
export async function getFolder(user: SessionUser, id: string): Promise<{ id: string; name: string; createdBy: string; version: number }> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db.from("file_folders").select("id, name, created_by, version").eq("id", id).maybeSingle();
  if (error) throw mapDbError(error);
  const r = z.object({ id: z.uuid(), name: z.string(), created_by: z.uuid(), version: z.number().int() }).safeParse(data);
  if (!r.success) throw notFound();
  return { id: r.data.id, name: r.data.name, createdBy: r.data.created_by, version: r.data.version };
}
