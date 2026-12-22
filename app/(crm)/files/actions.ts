"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { defineAction } from "@/lib/server/action";
import { getFolder, getLibraryFile } from "@/lib/server/dal/library";
import { AppError, conflict, forbidden, mapDbError } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { uuid } from "@/lib/validation/common";

// Раздел «Файлы»: папку создаёт любой сотрудник; переименовать и удалить папку или файл — автор или руководитель
// (как скрипты). Удаление мягкое: строка остаётся (журнал), уже отправленные клиентам сообщения не ломаются.

const STAFF = ["admin", "manager"] as const;
const name = z.string().trim().min(1, "Введите название").max(80, "Не длиннее 80 символов");

function owns(user: { id: string; role: string }, createdBy: string): void {
  if (user.role !== "admin" && createdBy !== user.id) throw forbidden();
}

/** Папка с таким названием уже есть (без учёта регистра и пробелов по краям) — понятный текст вместо «такая запись есть». */
function folderError(error: { code?: string; message?: string }): AppError {
  return error.code === "23505" ? new AppError("invalid", "Папка с таким названием уже есть.") : mapDbError(error);
}

export const createFolderAction = defineAction({
  name: "files.createFolder",
  schema: z.strictObject({ name }),
  roles: STAFF,
  rateLimit: { scope: "files_folder", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.from("file_folders").insert({ name: input.name, created_by: user.id }).select("id").single();
    if (error) throw folderError(error);
    revalidatePath("/files");
    return { id: z.object({ id: z.uuid() }).parse(data).id };
  },
});

export const renameFolderAction = defineAction({
  name: "files.renameFolder",
  schema: z.strictObject({ id: uuid, version: z.number().int(), name }),
  roles: STAFF,
  rateLimit: { scope: "files_folder", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const folder = await getFolder(user, input.id);
    owns(user, folder.createdBy);
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("file_folders")
      .update({ name: input.name })
      .eq("id", input.id)
      .eq("version", input.version)
      .is("deleted_at", null)
      .select("id");
    if (error) throw folderError(error);
    if (!data?.length) throw conflict();
    revalidatePath("/files");
    return { ok: true };
  },
});

export const deleteFolderAction = defineAction({
  name: "files.deleteFolder",
  schema: z.strictObject({ id: uuid }),
  roles: STAFF,
  rateLimit: { scope: "files_delete", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const folder = await getFolder(user, input.id);
    owns(user, folder.createdBy);
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const now = new Date().toISOString();
    // сначала файлы папки, потом сама папка
    const files = await admin.from("library_files").update({ deleted_at: now, deleted_by: user.id }).eq("folder_id", input.id).is("deleted_at", null);
    if (files.error) throw mapDbError(files.error);
    const { error } = await admin.from("file_folders").update({ deleted_at: now, deleted_by: user.id }).eq("id", input.id).is("deleted_at", null);
    if (error) throw mapDbError(error);
    revalidatePath("/files");
    return { ok: true };
  },
});

export const renameFileAction = defineAction({
  name: "files.renameFile",
  schema: z.strictObject({ id: uuid, version: z.number().int(), name: z.string().trim().min(1, "Введите название").max(200) }),
  roles: STAFF,
  rateLimit: { scope: "files_file", max: 120, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const file = await getLibraryFile(user, input.id);
    owns(user, file.created_by);
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("library_files")
      .update({ filename: input.name })
      .eq("id", input.id)
      .eq("version", input.version)
      .is("deleted_at", null)
      .select("id");
    if (error) throw mapDbError(error);
    if (!data?.length) throw conflict();
    revalidatePath("/files");
    return { ok: true };
  },
});

export const deleteFileAction = defineAction({
  name: "files.deleteFile",
  schema: z.strictObject({ id: uuid }),
  roles: STAFF,
  rateLimit: { scope: "files_delete", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const file = await getLibraryFile(user, input.id);
    owns(user, file.created_by);
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin
      .from("library_files")
      .update({ deleted_at: new Date().toISOString(), deleted_by: user.id })
      .eq("id", input.id)
      .is("deleted_at", null);
    if (error) throw mapDbError(error);
    revalidatePath("/files");
    return { ok: true };
  },
});
