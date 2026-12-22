"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { addStageSchema, archiveStageSchema, moveStageOrderSchema, updateStageSchema } from "@/lib/validation/admin";
import { defineAction } from "@/lib/server/action";
import { AppError, conflict, mapDbError, notFound } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { createUserClient } from "@/lib/server/supabase/user";

const stageRow = z.object({ id: z.uuid(), pipeline_id: z.uuid(), sort: z.number().int(), is_system: z.boolean(), kind: z.enum(["open", "won", "lost"]) });

async function loadStage(stageId: string) {
  const db = await createUserClient();
  const { data, error } = await db.from("pipeline_stages").select("id, pipeline_id, sort, is_system, kind").eq("id", stageId).maybeSingle();
  if (error) throw mapDbError(error);
  const r = stageRow.safeParse(data);
  if (!r.success) throw notFound();
  return r.data;
}

function done() {
  revalidatePath("/admin/pipeline");
  revalidatePath("/deals");
}

export const updateStageAction = defineAction({
  name: "pipeline.updateStage",
  schema: updateStageSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const stage = await loadStage(input.stageId);
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("pipeline_stages")
      .update({ name: input.name, color_key: input.colorKey })
      .eq("id", stage.id)
      .eq("version", input.version)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    done();
    return { ok: true };
  },
});

/** Порядок этапов: меняем местами с соседом. Закрывающие этапы («Завершено», «Отказ») всегда в конце. */
export const moveStageOrderAction = defineAction({
  name: "pipeline.moveStage",
  schema: moveStageOrderSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const stage = await loadStage(input.stageId);
    if (stage.kind !== "open") throw new AppError("guard", "«Завершено» и «Отказ» всегда стоят в конце воронки.");
    const db = await createUserClient();
    const { data, error } = await db
      .from("pipeline_stages")
      .select("id, pipeline_id, sort, is_system, kind")
      .eq("pipeline_id", stage.pipeline_id)
      .eq("kind", "open")
      .is("archived_at", null)
      .order("sort");
    if (error) throw mapDbError(error);
    const list = z.array(stageRow).parse(data ?? []);
    const i = list.findIndex((s) => s.id === stage.id);
    const j = input.direction === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= list.length) return { ok: true };
    const a = list[i]!;
    const b = list[j]!;
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const r1 = await admin.from("pipeline_stages").update({ sort: b.sort }).eq("id", a.id);
    if (r1.error) throw mapDbError(r1.error);
    const r2 = await admin.from("pipeline_stages").update({ sort: a.sort }).eq("id", b.id);
    if (r2.error) throw mapDbError(r2.error);
    done();
    return { ok: true };
  },
});

export const addStageAction = defineAction({
  name: "pipeline.addStage",
  schema: addStageSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const after = await loadStage(input.afterStageId);
    if (after.kind !== "open") throw new AppError("guard", "Новый рабочий этап ставится перед «Завершено».");
    const db = await createUserClient();
    const { data, error } = await db
      .from("pipeline_stages")
      .select("sort")
      .eq("pipeline_id", after.pipeline_id)
      .gt("sort", after.sort)
      .order("sort")
      .limit(1)
      .maybeSingle();
    if (error) throw mapDbError(error);
    const nextSort = (data as { sort?: number } | null)?.sort ?? after.sort + 20;
    const sort = Math.floor((after.sort + nextSort) / 2);
    if (sort === after.sort) throw new AppError("guard", "Нет места между этапами — сначала переставьте этапы.");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error: iErr } = await admin.from("pipeline_stages").insert({
      pipeline_id: after.pipeline_id,
      name: input.name,
      color_key: input.colorKey,
      sort,
      kind: "open",
      is_system: false,
    });
    if (iErr) throw mapDbError(iErr);
    done();
    return { ok: true };
  },
});

export const archiveStageAction = defineAction({
  name: "pipeline.archiveStage",
  schema: archiveStageSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const stage = await loadStage(input.stageId);
    if (stage.is_system) throw new AppError("guard", "Системный этап нельзя убрать — на нём работает автоматика.");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("pipeline_stages")
      .update({ archived_at: new Date().toISOString() })
      .eq("id", stage.id)
      .eq("version", input.version)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    done();
    return { ok: true };
  },
});
