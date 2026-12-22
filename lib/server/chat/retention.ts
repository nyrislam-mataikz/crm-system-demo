import "server-only";
import { z } from "zod";
import { CHAT_FILE_RETENTION_DAYS, CHAT_VIDEO_RETENTION_DAYS } from "@/lib/domain/file-retention";
import { errorFields, log } from "../log";
import { createAdminClient } from "../supabase/admin";

// Удаление файлов переписки по сроку хранения (крон раз в 5 минут, вместе с докачкой файлов):
// пачка кандидатов → файлы из хранилища → отметка в базе. Отмечается только то, что удалилось из хранилища.

const candidate = z.object({ kind: z.enum(["chat", "deal_file"]), id: z.uuid(), bucket: z.enum(["chat-media", "deal-files"]), storage_path: z.string() });

export async function purgeExpiredChatFiles(opts: { limit?: number; requestId: string }): Promise<{ purged: number }> {
  const admin = createAdminClient({ actorId: null, actorKind: "cron", requestId: opts.requestId });
  const days = { p_video_days: CHAT_VIDEO_RETENTION_DAYS, p_other_days: CHAT_FILE_RETENTION_DAYS };
  const { data, error } = await admin.rpc("svc_chat_file_retention_candidates", { ...days, p_limit: opts.limit ?? 200 });
  if (error) {
    log.error("chat_retention_candidates_failed", { request_id: opts.requestId, ...errorFields(error) });
    return { purged: 0 };
  }
  const rows = z.array(candidate).parse(data ?? []);
  if (rows.length === 0) return { purged: 0 };

  const removed = new Set<string>();
  for (const bucket of ["chat-media", "deal-files"] as const) {
    const batch = rows.filter((r) => r.bucket === bucket);
    for (let i = 0; i < batch.length; i += 100) {
      const part = batch.slice(i, i + 100);
      // уже удалённый файл ошибкой не считается — строка просто отмечается
      const { error: rmErr } = await admin.storage.from(bucket).remove(part.map((r) => r.storage_path));
      if (rmErr) {
        log.error("chat_retention_remove_failed", { request_id: opts.requestId, bucket, ...errorFields(rmErr) });
        continue;
      }
      for (const r of part) removed.add(r.id);
    }
  }

  const done = rows.filter((r) => removed.has(r.id));
  const { data: marked, error: markErr } = await admin.rpc("svc_mark_chat_files_expired", {
    ...days,
    p_chat_ids: done.filter((r) => r.kind === "chat").map((r) => r.id),
    p_file_ids: done.filter((r) => r.kind === "deal_file").map((r) => r.id),
  });
  if (markErr) {
    log.error("chat_retention_mark_failed", { request_id: opts.requestId, ...errorFields(markErr) });
    return { purged: 0 };
  }
  return { purged: z.number().int().parse(marked) };
}
