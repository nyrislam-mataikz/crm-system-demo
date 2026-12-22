import { z } from "zod";
import { OUTBOUND_FILE_MAX_BYTES } from "@/lib/chat/limits";
import { apiError, BodyTooLargeError, jsonNoStore, readBodyCapped } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { sendMedia } from "@/lib/server/chat/send";
import { AppError, notFound } from "@/lib/server/errors";
import { rateLimit, rlKey } from "@/lib/server/rate-limit";
import { assertSameOrigin, getRequestId } from "@/lib/server/request";

// Отправка файла клиенту. Файл идёт через сервер (не в хранилище напрямую): тип проверяется по содержимому,
// размер — по ходу чтения. Защита от подделки запроса с чужого сайта — проверка Origin.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// файл + запас на заголовки multipart и подпись
const MAX_BODY = OUTBOUND_FILE_MAX_BYTES + 128 * 1024;

const fields = z.strictObject({
  clientMsgId: z.uuid(),
  caption: z.string().max(10_000).optional(),
});

export async function POST(req: Request, ctx: RouteContext<"/api/chats/threads/[id]/media">) {
  const requestId = await getRequestId();
  try {
    assertSameOrigin(req);
    const user = await requireActor(["admin", "manager"]);
    const { id } = await ctx.params;
    if (!z.uuid().safeParse(id).success) throw notFound();
    await rateLimit(rlKey("chat_media", user.id), 10, 60, requestId);

    let raw: Uint8Array;
    try {
      raw = await readBodyCapped(req, MAX_BODY);
    } catch (err) {
      if (err instanceof BodyTooLargeError) throw new AppError("invalid", "Файл больше 10 МБ — такие отправить нельзя.");
      throw err;
    }
    const contentType = req.headers.get("content-type") ?? "";
    if (!contentType.startsWith("multipart/form-data")) throw new AppError("invalid", "Проверьте файл.");
    const form = await new Request("http://upload.local/", { method: "POST", body: raw as BodyInit, headers: { "content-type": contentType } }).formData();

    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new AppError("invalid", "Выберите файл.");
    const caption = form.get("caption");
    const parsed = fields.safeParse({
      clientMsgId: form.get("clientMsgId"),
      ...(typeof caption === "string" && caption ? { caption } : {}),
    });
    if (!parsed.success) throw new AppError("invalid", "Проверьте введённые данные.");

    const result = await sendMedia(
      user,
      {
        threadId: id,
        clientMsgId: parsed.data.clientMsgId,
        bytes: new Uint8Array(await file.arrayBuffer()),
        declaredMime: file.type || null,
        filename: file.name || null,
        caption: parsed.data.caption ?? null,
      },
      requestId,
    );
    return jsonNoStore(result);
  } catch (err) {
    return apiError(err, requestId, "chats.media_send");
  }
}
