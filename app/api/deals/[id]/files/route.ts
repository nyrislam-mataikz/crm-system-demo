import { z } from "zod";
import { DEAL_FILE_MAX_BYTES } from "@/lib/domain/deal-files";
import { apiError, BodyTooLargeError, jsonNoStore, readBodyCapped } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { uploadDealFile } from "@/lib/server/deal-files";
import { AppError, notFound } from "@/lib/server/errors";
import { rateLimit, rlKey } from "@/lib/server/rate-limit";
import { assertSameOrigin, getRequestId } from "@/lib/server/request";
import { revalidatePath } from "next/cache";

// Загрузка файла в сделку (фото, договор, смета, чек к оплате) с примечанием «что в файле» по желанию.
// Файл идёт через сервер: тип проверяется по содержимому, размер — по ходу чтения. Подделку запроса с чужого
// сайта отсекает проверка Origin.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// файл + запас на заголовки multipart и примечание
const MAX_BODY = DEAL_FILE_MAX_BYTES + 128 * 1024;

export async function POST(req: Request, ctx: RouteContext<"/api/deals/[id]/files">) {
  const requestId = await getRequestId();
  try {
    assertSameOrigin(req);
    const user = await requireActor(["admin", "manager"]);
    const { id } = await ctx.params;
    if (!z.uuid().safeParse(id).success) throw notFound();
    await rateLimit(rlKey("deal_file", user.id), 30, 60, requestId);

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
    const note = form.get("note");
    // чек к оплате или договор (по умолчанию — обычный файл)
    const kindRaw = form.get("kind");
    const kind = kindRaw === "receipt" || kindRaw === "contract" ? kindRaw : "upload";
    const paymentRaw = form.get("paymentId");
    const paymentId = typeof paymentRaw === "string" && z.uuid().safeParse(paymentRaw).success ? paymentRaw : null;

    const saved = await uploadDealFile(
      user,
      {
        dealId: id,
        bytes: new Uint8Array(await file.arrayBuffer()),
        declaredMime: file.type || null,
        filename: file.name || null,
        note: typeof note === "string" ? note : null,
        kind,
        paymentId,
      },
      requestId,
    );
    revalidatePath("/deals/[number]", "page");
    return jsonNoStore(saved);
  } catch (err) {
    return apiError(err, requestId, "deals.file_upload");
  }
}
