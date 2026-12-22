import { z } from "zod";
import { DEAL_FILE_MAX_BYTES } from "@/lib/domain/deal-files";
import { apiError, BodyTooLargeError, jsonNoStore, readBodyCapped } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { uploadDoorFile } from "@/lib/server/deal-files";
import { AppError, notFound } from "@/lib/server/errors";
import { rateLimit, rlKey } from "@/lib/server/rate-limit";
import { assertSameOrigin, getRequestId } from "@/lib/server/request";

// Фото или файл к двери в бланке замера (снимок проёма, стены, эскиз). Загружает замерщик своего назначенного замера
// или сотрудник, ведущий замер (canMeasurement «upload»). Тип — по содержимому, размер — по ходу чтения, Origin проверяется.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = DEAL_FILE_MAX_BYTES + 64 * 1024;

export async function POST(req: Request, ctx: RouteContext<"/api/measurements/[id]/files">) {
  const requestId = await getRequestId();
  try {
    assertSameOrigin(req);
    const user = await requireActor(["admin", "manager", "measurer"]);
    const { id } = await ctx.params;
    if (!z.uuid().safeParse(id).success) throw notFound();
    await rateLimit(rlKey("door_file", user.id), 60, 600, requestId);

    let raw: Uint8Array;
    try {
      raw = await readBodyCapped(req, MAX_BODY);
    } catch (err) {
      if (err instanceof BodyTooLargeError) throw new AppError("invalid", "Файл больше 20 МБ.");
      throw err;
    }
    const contentType = req.headers.get("content-type") ?? "";
    if (!contentType.startsWith("multipart/form-data")) throw new AppError("invalid", "Проверьте файл.");
    const form = await new Request("http://upload.local/", { method: "POST", body: raw as BodyInit, headers: { "content-type": contentType } }).formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new AppError("invalid", "Выберите файл.");

    const saved = await uploadDoorFile(
      user,
      { measurementId: id, bytes: new Uint8Array(await file.arrayBuffer()), declaredMime: file.type || null, filename: file.name || null },
      requestId,
    );
    return jsonNoStore(saved);
  } catch (err) {
    return apiError(err, requestId, "measurements.door_file");
  }
}
