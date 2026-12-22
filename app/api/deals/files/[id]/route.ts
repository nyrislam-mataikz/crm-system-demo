import type { NextRequest } from "next/server";
import { z } from "zod";
import { dealFileView } from "@/lib/domain/deal-files";
import { apiError } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { getDealFileForUser, readDealPdf, signedDealFileUrl } from "@/lib/server/deal-files";
import { notFound } from "@/lib/server/errors";
import { getRequestId } from "@/lib/server/request";

// Файл сделки: права проверяет RLS (файл виден → можно открыть), затем редирект на ссылку хранилища на 2 минуты.
// Фото, PDF и видео открываются в браузере, остальное — только скачивание. ?view=pdf — байты PDF для предпросмотра в CRM.

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: RouteContext<"/api/deals/files/[id]">) {
  const requestId = await getRequestId();
  try {
    // замерщик — только фото и файлы дверей своего замера (решает RLS)
    const user = await requireActor(["admin", "manager", "measurer"]);
    const { id } = await ctx.params;
    if (!z.uuid().safeParse(id).success) throw notFound();
    const file = await getDealFileForUser(user, id);
    if (!file) throw notFound();
    if (req.nextUrl.searchParams.get("view") === "pdf") {
      // только PDF (тип определён по содержимому при загрузке) — иначе любой файл открывался бы на домене CRM
      if (file.mime !== "application/pdf") throw notFound();
      const bytes = await readDealPdf(file.path, requestId);
      if (!bytes) throw notFound();
      return new Response(bytes as BodyInit, {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": "inline",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
        },
      });
    }
    const forceDownload = req.nextUrl.searchParams.get("download") === "1" || dealFileView(file.mime) === "download";
    const url = await signedDealFileUrl(file.path, forceDownload ? (file.filename ?? "file") : false, requestId);
    if (!url) throw notFound();
    return new Response(null, {
      status: 302,
      headers: { Location: url, "Cache-Control": "private, max-age=60", "Referrer-Policy": "no-referrer" },
    });
  } catch (err) {
    return apiError(err, requestId, "deals.file_open");
  }
}
