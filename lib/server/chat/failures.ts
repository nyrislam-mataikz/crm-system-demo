import "server-only";
import { z } from "zod";
import type { SessionUser } from "../auth";
import { AppError, mapDbError, notFound } from "../errors";
import { createAdminClient } from "../supabase/admin";
import { replayItem } from "../wazzup/webhook";

// Очередь сбоев приёма сообщений (Управление → WhatsApp): повторить обработку события.

const failureRow = z.object({ id: z.number(), kind: z.string(), payload: z.unknown(), resolved_at: z.string().nullable() });

function assertAdmin(user: SessionUser): void {
  if (user.role !== "admin" || user.aal !== "aal2") throw new AppError("forbidden", "Только для руководителя.");
}

/** Повторить обработку события из очереди сбоев. */
export async function replayFailure(user: SessionUser, id: number, requestId: string): Promise<{ ok: boolean; message: string; mediaMessageIds: string[] }> {
  assertAdmin(user);
  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
  const { data, error } = await admin.from("chat_webhook_failures").select("id, kind, payload, resolved_at").eq("id", id).maybeSingle();
  if (error) throw mapDbError(error);
  const f = failureRow.safeParse(data);
  if (!f.success || f.data.resolved_at) throw notFound();

  const outcome = await replayItem(admin, f.data.kind, f.data.payload, requestId);
  if (!outcome.ok || outcome.deferred > 0) {
    return { ok: false, message: "Не получилось: причина ещё не устранена (формат не поддерживается или ошибка базы).", mediaMessageIds: [] };
  }
  const { error: rErr } = await admin.rpc("svc_resolve_chat_webhook_failure", { p_actor: user.id, p_id: f.data.id, p_resolution: "replayed" });
  if (rErr) throw mapDbError(rErr);
  return {
    ok: true,
    message: `Обработано: сообщений ${outcome.inserted}, повторов ${outcome.duplicates}, статусов ${outcome.statuses}.`,
    mediaMessageIds: outcome.mediaMessageIds,
  };
}
