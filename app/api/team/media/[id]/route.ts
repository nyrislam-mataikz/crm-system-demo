import type { NextRequest } from "next/server";
import { z } from "zod";
import { isInlineMime } from "@/lib/chat/media-types";
import { apiError } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { getTeamMessageMedia } from "@/lib/server/dal/team-chat";
import { notFound } from "@/lib/server/errors";
import { getRequestId } from "@/lib/server/request";
import { readTeamFile, signedTeamUrl } from "@/lib/server/team/media";

// Файл из внутреннего чата: права проверяет RLS (сообщение видно → файл можно), затем редирект на ссылку хранилища,
// которая живёт 2 минуты. Небезопасные для показа типы — только вложением.
// ?view=audio — байты голосового (до 16 МБ) с домена CRM: по ним рисуется волна, как в переписке с клиентами.

const AUDIO_VIEW_MAX = 16 * 1024 * 1024;

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: RouteContext<"/api/team/media/[id]">) {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager", "measurer"]);
    const { id } = await ctx.params;
    if (!z.uuid().safeParse(id).success) throw notFound();
    const media = await getTeamMessageMedia(user, id);
    if (!media) throw notFound();
    if (req.nextUrl.searchParams.get("view") === "audio") {
      if (!/^audio\/(ogg|mpeg|mp4|aac|amr)$/.test(media.mime) || media.size > AUDIO_VIEW_MAX) throw notFound();
      const bytes = await readTeamFile(media.path, requestId);
      if (!bytes) throw notFound();
      return new Response(bytes as BodyInit, {
        headers: {
          "Content-Type": media.mime,
          "Content-Disposition": "inline",
          "Cache-Control": "private, max-age=3600",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
        },
      });
    }
    const forceDownload = req.nextUrl.searchParams.get("download") === "1" || !isInlineMime(media.mime);
    const url = await signedTeamUrl(media.path, forceDownload ? (media.name ?? "file") : false, requestId);
    if (!url) throw notFound();
    return new Response(null, {
      status: 302,
      headers: { Location: url, "Cache-Control": "private, max-age=60", "Referrer-Policy": "no-referrer" },
    });
  } catch (err) {
    return apiError(err, requestId, "team.media");
  }
}
