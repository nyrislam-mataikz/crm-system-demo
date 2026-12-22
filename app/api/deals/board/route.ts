import { z } from "zod";
import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { getBoardStageCards } from "@/lib/server/dal/deals";
import { AppError } from "@/lib/server/errors";
import { getRequestId } from "@/lib/server/request";
import { TASK_FILTERS } from "@/lib/domain/task-filter";
import { resolvePeriod } from "@/lib/domain/periods";

// «Показать ещё» в колонке доски сделок: следующие карточки этапа с тем же отбором (ответственный, поиск, задачи). Только чтение.

export const dynamic = "force-dynamic";

const params = z.object({
  stage: z.uuid(),
  owner: z.enum(["all", "mine", "unassigned", "shared"]).default("all"),
  q: z.string().max(100).optional(),
  task: z.enum(TASK_FILTERS).optional(),
  offset: z.coerce.number().int().min(0).max(5000),
  // отбор руководителя: ответственный и когда поступила заявка
  emp: z.uuid().optional(),
  p: z.string().max(20).optional(),
  from: z.string().max(10).optional(),
  to: z.string().max(10).optional(),
});

export async function GET(req: Request) {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager"]);
    const sp = new URL(req.url).searchParams;
    const p = params.safeParse({
      stage: sp.get("stage"),
      owner: sp.get("owner") || undefined,
      q: sp.get("q") || undefined,
      task: sp.get("task") || undefined,
      offset: sp.get("offset"),
      emp: sp.get("emp") || undefined,
      p: sp.get("p") || undefined,
      from: sp.get("from") || undefined,
      to: sp.get("to") || undefined,
    });
    if (!p.success) throw new AppError("invalid", "Проверьте параметры.");
    const period = p.data.p ? resolvePeriod({ p: p.data.p, from: p.data.from, to: p.data.to }) : null;
    const extra = user.role === "admin" ? { employeeId: p.data.emp ?? null, from: period?.from ?? null, to: period?.to ?? null } : undefined;
    return jsonNoStore(
      await getBoardStageCards(user, { stageId: p.data.stage, owner: p.data.owner, q: p.data.q, task: p.data.task, offset: p.data.offset, extra }),
    );
  } catch (err) {
    return apiError(err, requestId, "deals.board_more");
  }
}
