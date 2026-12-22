import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { listActiveCalls, myExtension } from "@/lib/server/dal/calls";
import { listStages } from "@/lib/server/dal/stages";
import { getRequestId } from "@/lib/server/request";

// Звонки, которые сейчас касаются сотрудника (звонит его телефон или он разговаривает) — для всплывающей карточки.
// Опрос раз в несколько секунд, только чтение.

export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager"]);
    const ext = await myExtension(user, requestId);
    const calls = await listActiveCalls(user, ext);
    const stages = calls.some((c) => c.dealStageId) ? await listStages({ includeArchived: true, all: true }) : [];
    return jsonNoStore({
      calls: calls.map((c) => {
        const s = stages.find((x) => x.id === c.dealStageId);
        return { ...c, stageName: s?.name ?? null, stageColor: s?.colorKey ?? null };
      }),
      hasExtension: ext !== null,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    return apiError(err, requestId, "calls.active");
  }
}
