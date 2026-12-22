import type { NextRequest } from "next/server";
import { z } from "zod";
import { isInlineMime } from "@/lib/chat/media-types";
import { apiError } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { readChatMedia, signedMediaUrl } from "@/lib/server/chat/media";
import { getMessageMedia } from "@/lib/server/dal/chats";
import { notFound } from "@/lib/server/errors";
import { getRequestId } from "@/lib/server/request";

// Файл из переписки: права проверяет RLS (сообщение видно → файл можно), затем редирект на ссылку
// хранилища, которая живёт 2 минуты. Небезопасные для показа типы отдаются только как вложение.
// ?view=audio — байты аудио (до 16 МБ) с домена CRM: по ним CRM рисует волну голосового, как в WhatsApp.

const AUDIO_VIEW_MAX = 16 * 1024 * 1024;

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: RouteContext<"/api/chats/media/[id]">) {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager"]);
    const { id } = await ctx.params;
    if (!z.uuid().safeParse(id).success) throw notFound();
    const media = await getMessageMedia(user, id);
    if (!media) throw notFound();
    if (req.nextUrl.searchParams.get("view") === "audio") {
      // только аудио (тип определён по содержимому при сохранении) — иначе любой файл открывался бы на домене CRM
      if (!media.mime || !/^audio\/(ogg|mpeg|mp4|aac|amr)$/.test(media.mime) || (media.size ?? AUDIO_VIEW_MAX + 1) > AUDIO_VIEW_MAX) throw notFound();
      const bytes = await readChatMedia(media.path, requestId);
      if (!bytes) throw notFound();
      return new Response(bytes as BodyInit, {
        headers: {
          "Content-Type": media.mime,
          "Content-Disposition": "inline",
          // файл по этому адресу не меняется: повторное открытие чата не качает его заново
          "Cache-Control": "private, max-age=3600",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
        },
      });
    }
    const forceDownload = req.nextUrl.searchParams.get("download") === "1" || !isInlineMime(media.mime);
    const url = await signedMediaUrl(media.path, forceDownload ? (media.filename ?? "file") : false, requestId);
    if (!url) throw notFound();
    return new Response(null, {
      status: 302,
      headers: { Location: url, "Cache-Control": "private, max-age=60", "Referrer-Policy": "no-referrer" },
    });
  } catch (err) {
    return apiError(err, requestId, "chats.media");
  }
}
