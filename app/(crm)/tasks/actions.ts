"use server";

import { revalidatePath } from "next/cache";
import { bizWallTimeToUtc } from "@/lib/domain/dates";
import { completeTaskSchema, createTaskSchema, taskIdSchema } from "@/lib/validation/deals";
import { defineAction } from "@/lib/server/action";
import { assertDealAccess, assertTaskAccess } from "@/lib/server/authz";
import { AppError, conflict, mapDbError } from "@/lib/server/errors";
import { listActiveStaff } from "@/lib/server/dal/stages";
import { createAdminClient } from "@/lib/server/supabase/admin";

const STAFF = ["admin", "manager"] as const;

function revalidateTasks(dealNumber?: number | null) {
  revalidatePath("/tasks");
  revalidatePath("/");
  if (dealNumber) revalidatePath(`/deals/${dealNumber}`);
}

export const createTaskAction = defineAction({
  name: "tasks.create",
  schema: createTaskSchema,
  roles: STAFF,
  rateLimit: { scope: "task_create", max: 120, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    let dealNumber: number | null = null;
    if (input.dealId) {
      const deal = await assertDealAccess(user, input.dealId, "add_task");
      dealNumber = deal.number;
    }
    const staff = await listActiveStaff();
    if (!staff.some((s) => s.id === input.assigneeId)) throw new AppError("invalid", "Выберите активного сотрудника.");
    // срок вводится по времени Алматы, хранится в UTC
    const dueAt = bizWallTimeToUtc(input.dueDate, input.dueTime).toISOString();
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.from("tasks").insert({
      deal_id: input.dealId ?? null,
      assignee_id: input.assigneeId,
      kind: input.kind,
      title: input.title,
      description: input.description,
      due_at: dueAt,
      created_by: user.id,
    });
    if (error) throw mapDbError(error);
    revalidateTasks(dealNumber);
    return { ok: true };
  },
});

export const completeTaskAction = defineAction({
  name: "tasks.complete",
  schema: completeTaskSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const task = await assertTaskAccess(user, input.taskId, "complete");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("tasks")
      .update({ status: "done", completed_at: new Date().toISOString(), completed_by: user.id, result: input.result })
      .eq("id", task.id)
      .eq("version", input.version)
      .select("deal:deals(number)")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidateTasks((data as { deal?: { number?: number } | null }).deal?.number ?? null);
    return { ok: true };
  },
});

export const cancelTaskAction = defineAction({
  name: "tasks.cancel",
  schema: taskIdSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const task = await assertTaskAccess(user, input.taskId, "cancel");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("tasks")
      .update({ status: "cancelled", completed_at: new Date().toISOString(), completed_by: user.id })
      .eq("id", task.id)
      .eq("version", input.version)
      .select("deal:deals(number)")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidateTasks((data as { deal?: { number?: number } | null }).deal?.number ?? null);
    return { ok: true };
  },
});

export const reopenTaskAction = defineAction({
  name: "tasks.reopen",
  schema: taskIdSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const task = await assertTaskAccess(user, input.taskId, "reopen");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("tasks")
      .update({ status: "open", completed_at: null, completed_by: null })
      .eq("id", task.id)
      .eq("version", input.version)
      .select("deal:deals(number)")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidateTasks((data as { deal?: { number?: number } | null }).deal?.number ?? null);
    return { ok: true };
  },
});
