import type { NextRequest } from "next/server";
import { z } from "zod";
import { apiError, jsonNoStore } from "@/lib/server/api";
import { threadAiState } from "@/lib/server/ai/state";
import { requireActor } from "@/lib/server/auth";
import { getThread, listMessages } from "@/lib/server/dal/chats";
import { notFound } from "@/lib/server/errors";
import { getRequestId } from "@/lib/server/request";

// Открытый чат: состояние («ждёт ответа», канал) + сообщения. Опрос раз в 5 с с ?since=.

export const dynamic = "force-dynamic";

const iso = z.iso.datetime({ offset: true }).nullable().catch(null);

export async function GET(req: NextRequest, ctx: RouteContext<"/api/chats/threads/[id]">) {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager"]);
    const { id } = await ctx.params;
    if (!z.uuid().safeParse(id).success) throw notFound();
    const sp = req.nextUrl.searchParams;
    const since = iso.parse(sp.get("since"));
    const beforeAt = iso.parse(sp.get("before"));
    const beforeId = z.uuid().nullable().catch(null).parse(sp.get("beforeId"));
    const before = beforeAt && beforeId ? { at: beforeAt, id: beforeId } : null;
    // время сервера фиксируем ДО чтения: следующий опрос не пропустит изменения, сделанные во время запроса
    const serverTime = new Date().toISOString();
    const [thread, messages] = await Promise.all([getThread(user, id), listMessages(user, id, { since, before })]);
    const ai = await threadAiState(thread.id, thread.chatType, requestId);
    return jsonNoStore({ thread, ai, messages: messages.items, hasMore: messages.hasMore, serverTime });
  } catch (err) {
    return apiError(err, requestId, "chats.thread");
  }
}
