import type { NextRequest } from "next/server";
import { z } from "zod";
import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { listThreads } from "@/lib/server/dal/chats";
import { getRequestId } from "@/lib/server/request";

// Список чатов для экрана «Чаты» (опрос раз в 15 с). Только чтение, права — RLS.

export const dynamic = "force-dynamic";

const query = z.object({
  filter: z.enum(["all", "unread", "awaiting", "mine", "unassigned"]).catch("all"),
  channel: z.uuid().nullable().catch(null),
  q: z.string().max(64).nullable().catch(null),
  before: z.iso.datetime({ offset: true }).nullable().catch(null),
  beforeId: z.uuid().nullable().catch(null),
});

export async function GET(req: NextRequest) {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager"]);
    const sp = req.nextUrl.searchParams;
    const p = query.parse({ filter: sp.get("filter"), channel: sp.get("channel"), q: sp.get("q"), before: sp.get("before"), beforeId: sp.get("beforeId") });
    const before = p.before && p.beforeId ? { at: p.before, id: p.beforeId } : null;
    const result = await listThreads(user, { filter: p.filter, channelId: p.channel, q: p.q, before });
    return jsonNoStore({ ...result, serverTime: new Date().toISOString() });
  } catch (err) {
    return apiError(err, requestId, "chats.threads");
  }
}
