import type { NextRequest } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { signedRecordingUrl } from "@/lib/server/calls/recordings";
import { getCallRecording } from "@/lib/server/dal/calls";
import { notFound } from "@/lib/server/errors";
import { getRequestId } from "@/lib/server/request";

// Запись разговора: права проверяет RLS (звонок виден → запись можно), затем редирект на ссылку хранилища на 2 минуты.

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: RouteContext<"/api/calls/[id]/recording">) {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager"]);
    const { id } = await ctx.params;
    if (!z.uuid().safeParse(id).success) throw notFound();
    const rec = await getCallRecording(user, id);
    if (!rec) throw notFound();
    const ext = rec.path.split(".").pop() ?? "mp3";
    const name = `zvonok-${rec.startedAt.slice(0, 16).replace(/[:T]/g, "-")}.${ext}`;
    const url = await signedRecordingUrl(rec.path, req.nextUrl.searchParams.get("download") === "1" ? name : false, requestId);
    if (!url) throw notFound();
    return new Response(null, {
      status: 302,
      headers: { Location: url, "Cache-Control": "private, max-age=60", "Referrer-Policy": "no-referrer" },
    });
  } catch (err) {
    return apiError(err, requestId, "calls.recording");
  }
}
