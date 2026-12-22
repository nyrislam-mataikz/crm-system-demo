import type { NextRequest } from "next/server";
import { z } from "zod";
import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { getTeamChat } from "@/lib/server/dal/team-chat";
import { notFound } from "@/lib/server/errors";
import { getRequestId } from "@/lib/server/request";

// Открытый чат: участники и сообщения. Без параметров — последние 50; ?before=N — раньше сообщения N;
// ?from=N — всё после N (опрос раз в 4 с: клиент присылает начало последних 50, так видны и удаления, и задачи).

export const dynamic = "force-dynamic";

const seq = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().catch(undefined);

export async function GET(req: NextRequest, ctx: RouteContext<"/api/team/chats/[id]">) {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager", "measurer"]);
    const { id } = await ctx.params;
    if (!z.uuid().safeParse(id).success) throw notFound();
    const sp = req.nextUrl.searchParams;
    const from = sp.has("from") ? seq.parse(sp.get("from")) : undefined;
    const before = sp.has("before") ? seq.parse(sp.get("before")) : undefined;
    return jsonNoStore(await getTeamChat(user, id, from !== undefined ? { from } : before !== undefined ? { before } : {}));
  } catch (err) {
    return apiError(err, requestId, "team.chat");
  }
}
