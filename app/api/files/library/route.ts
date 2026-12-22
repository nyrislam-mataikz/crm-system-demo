import { z } from "zod";
import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { listFolderFiles, listFolders } from "@/lib/server/dal/library";
import { notFound } from "@/lib/server/errors";
import { getRequestId } from "@/lib/server/request";

// Раздел «Файлы» для окна переписки (кнопка «Скрипты» → «Файлы»): без папки — список папок, с папкой — её файлы
// со ссылками на просмотр (на 10 минут). Только сотрудникам, без кэширования.

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager"]);
    const folder = new URL(req.url).searchParams.get("folder");
    if (folder === null) return jsonNoStore({ folders: await listFolders(user) });
    if (!z.uuid().safeParse(folder).success) throw notFound();
    return jsonNoStore({ files: await listFolderFiles(user, folder, requestId) });
  } catch (err) {
    return apiError(err, requestId, "files.library");
  }
}
