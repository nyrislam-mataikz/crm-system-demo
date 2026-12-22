import { z } from "zod";
import { apiError, BodyTooLargeError, jsonNoStore, readBodyCapped } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { findOwnTeamMessage, teamChatVisible } from "@/lib/server/dal/team-chat";
import { AppError, mapDbError, notFound } from "@/lib/server/errors";
import { rateLimit, rlKey } from "@/lib/server/rate-limit";
import { assertSameOrigin, getRequestId } from "@/lib/server/request";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { prepareTeamFile, removeTeamFiles, TEAM_UPLOAD_MAX, uploadTeamFile } from "@/lib/server/team/media";

// Фото, видео, голосовое или документ во внутренний чат. Файл идёт через сервер: тип проверяется по содержимому,
// размер — по ходу чтения. Этот адрес не проходит через proxy.ts (тело до 40 МБ), поэтому всё проверяется здесь:
// Origin (подделка запроса с чужого сайта), вход, видимость чата (RLS), затем svc_team_send (участник, не архив).

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MAX_BODY = TEAM_UPLOAD_MAX + 256 * 1024;

const fields = z.strictObject({
  chatId: z.uuid(),
  clientMsgId: z.uuid(),
  caption: z.string().trim().max(4000).optional(),
});

export async function POST(req: Request) {
  const requestId = await getRequestId();
  try {
    assertSameOrigin(req);
    const user = await requireActor(["admin", "manager", "measurer"]);
    await rateLimit(rlKey("team_upload", user.id), 20, 60, requestId);

    let raw: Uint8Array;
    try {
      raw = await readBodyCapped(req, MAX_BODY);
    } catch (err) {
      if (err instanceof BodyTooLargeError) throw new AppError("invalid", "Файл больше 40 МБ — такой отправить нельзя.");
      throw err;
    }
    const contentType = req.headers.get("content-type") ?? "";
    if (!contentType.startsWith("multipart/form-data")) throw new AppError("invalid", "Проверьте файл.");
    const form = await new Request("http://upload.local/", { method: "POST", body: raw as BodyInit, headers: { "content-type": contentType } }).formData();
    raw = new Uint8Array(); // тело больше не нужно — память освобождается раньше

    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new AppError("invalid", "Выберите файл.");
    const caption = form.get("caption");
    const parsed = fields.safeParse({
      chatId: form.get("chatId"),
      clientMsgId: form.get("clientMsgId"),
      ...(typeof caption === "string" && caption.trim() ? { caption } : {}),
    });
    if (!parsed.success) throw new AppError("invalid", "Проверьте введённые данные.");
    const { chatId, clientMsgId } = parsed.data;

    // повтор после сбоя связи: сообщение уже есть — второй раз файл не кладём
    const existing = await findOwnTeamMessage(user, clientMsgId);
    if (existing) {
      if (existing.chatId !== chatId) throw new AppError("invalid", "Проверьте введённые данные.");
      return jsonNoStore({ id: existing.id, seq: existing.seq });
    }
    if (!(await teamChatVisible(chatId))) throw notFound();

    const bytes = new Uint8Array(await file.arrayBuffer());
    const prepared = prepareTeamFile(bytes, file.type || null, file.name || null);
    if ("error" in prepared) throw new AppError("invalid", prepared.error);

    const path = `chat/${chatId}/${crypto.randomUUID()}.${prepared.ext}`;
    if (!(await uploadTeamFile(path, bytes, prepared.mime, requestId))) throw new AppError("internal", "Не удалось сохранить файл. Попробуйте ещё раз.");

    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_team_send", {
      p_actor: user.id,
      p_chat: chatId,
      p_client_msg_id: clientMsgId,
      p_body: parsed.data.caption ?? null,
      p_media: { kind: prepared.kind, path, mime: prepared.mime, size: prepared.size, name: prepared.name },
    });
    if (error) {
      await removeTeamFiles([path], requestId);
      throw mapDbError(error);
    }
    const row = z.array(z.object({ id: z.uuid(), seq: z.number() })).length(1).parse(data)[0]!;
    return jsonNoStore({ id: row.id, seq: row.seq });
  } catch (err) {
    return apiError(err, requestId, "team.upload");
  }
}
