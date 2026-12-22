"use server";

import { revalidatePath } from "next/cache";
import { bizToday } from "@/lib/domain/dates";
import { defineAction } from "@/lib/server/action";
import { conflict, forbidden, mapDbError, notFound } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { createUserClient } from "@/lib/server/supabase/user";
import type { SessionUser } from "@/lib/server/auth";
import {
  archiveMachineSchema,
  archivePartSchema,
  machineNoteSchema,
  saveMachineSchema,
  savePartSchema,
  servicePartSchema,
  workshopDoneStageSchema,
} from "@/lib/validation/erp";

// Цех: станки и детали ведёт руководитель; отметить обслуживание и оставить примечание может и сотрудник цеха.
// Сотрудник цеха видит станки через RLS — объект сначала грузится от его имени (иначе 404), потом пишет сервер.

function revalidate() {
  revalidatePath("/erp/workshop");
}

/** Руководитель или сотрудник цеха. */
function assertWorkshop(user: SessionUser): void {
  if (user.role !== "admin" && user.team !== "workshop") throw forbidden();
}

export const saveMachineAction = defineAction({
  name: "erp.machine.save",
  schema: saveMachineSchema,
  roles: ["admin"],
  rateLimit: { scope: "erp_machine", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    if (input.id) {
      const { data, error } = await admin
        .from("erp_machines")
        .update({ name: input.name, note: input.note ?? null })
        .eq("id", input.id)
        .eq("version", input.version ?? -1)
        .is("archived_at", null)
        .select("id")
        .maybeSingle();
      if (error) throw mapDbError(error);
      if (!data) throw conflict();
      revalidate();
      return { id: input.id };
    }
    const { data, error } = await admin.from("erp_machines").insert({ name: input.name, note: input.note ?? null, created_by: user.id }).select("id").single();
    if (error) throw mapDbError(error);
    revalidate();
    return { id: data.id as string };
  },
});

export const archiveMachineAction = defineAction({
  name: "erp.machine.archive",
  schema: archiveMachineSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("erp_machines")
      .update({ archived_at: new Date().toISOString(), archived_by: user.id })
      .eq("id", input.id)
      .eq("version", input.version)
      .is("archived_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidate();
    return { ok: true };
  },
});

export const savePartAction = defineAction({
  name: "erp.part.save",
  schema: savePartSchema,
  roles: ["admin"],
  rateLimit: { scope: "erp_part", max: 120, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data: machine, error: mErr } = await admin.from("erp_machines").select("id").eq("id", input.machineId).is("archived_at", null).maybeSingle();
    if (mErr) throw mapDbError(mErr);
    if (!machine) throw notFound();
    const values = { name: input.name, note: input.note ?? null, resource_kind: input.resourceKind, resource_total: input.resourceTotal, installed_on: input.installedOn };
    if (input.id) {
      const { data, error } = await admin
        .from("erp_machine_parts")
        .update(values)
        .eq("id", input.id)
        .eq("machine_id", input.machineId)
        .eq("version", input.version ?? -1)
        .is("archived_at", null)
        .select("id")
        .maybeSingle();
      if (error) throw mapDbError(error);
      if (!data) throw conflict();
      revalidate();
      return { id: input.id };
    }
    const { data, error } = await admin.from("erp_machine_parts").insert({ machine_id: input.machineId, created_by: user.id, ...values }).select("id").single();
    if (error) throw mapDbError(error);
    const { error: evErr } = await admin
      .from("erp_machine_events")
      .insert({ machine_id: input.machineId, part_id: data.id, kind: "installed", occurred_on: input.installedOn, note: `Добавлена деталь «${input.name}»`, actor_id: user.id });
    if (evErr) throw mapDbError(evErr);
    revalidate();
    return { id: data.id as string };
  },
});

export const archivePartAction = defineAction({
  name: "erp.part.archive",
  schema: archivePartSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("erp_machine_parts")
      .update({ archived_at: new Date().toISOString(), archived_by: user.id })
      .eq("id", input.id)
      .eq("version", input.version)
      .is("archived_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidate();
    return { ok: true };
  },
});

/** Обслужили или заменили деталь: ресурс считается заново с этой даты. Руководитель и цех. */
export const servicePartAction = defineAction({
  name: "erp.part.service",
  schema: servicePartSchema,
  roles: ["admin", "manager"],
  rateLimit: { scope: "erp_service", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    assertWorkshop(user);
    // деталь видна этому сотруднику (RLS) — иначе 404 без подсказки, существует ли она
    const db = await createUserClient();
    const { data: part, error: pErr } = await db.from("erp_machine_parts").select("id").eq("id", input.id).is("archived_at", null).maybeSingle();
    if (pErr) throw mapDbError(pErr);
    if (!part) throw notFound();
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.rpc("svc_erp_part_service", {
      p_actor: user.id,
      p_part: input.id,
      p_version: input.version,
      p_kind: input.kind,
      p_occurred_on: input.occurredOn,
      p_note: input.note ?? null,
      p_new_total: input.kind === "replaced" ? input.newTotal : null,
    });
    if (error) throw mapDbError(error);
    revalidate();
    return { ok: true };
  },
});

/** Примечание к станку (в журнал). Руководитель и цех. */
export const machineNoteAction = defineAction({
  name: "erp.machine.note",
  schema: machineNoteSchema,
  roles: ["admin", "manager"],
  rateLimit: { scope: "erp_note", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    assertWorkshop(user);
    const db = await createUserClient();
    const { data: machine, error: mErr } = await db.from("erp_machines").select("id").eq("id", input.machineId).is("archived_at", null).maybeSingle();
    if (mErr) throw mapDbError(mErr);
    if (!machine) throw notFound();
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin
      .from("erp_machine_events")
      .insert({ machine_id: input.machineId, kind: "note", occurred_on: bizToday(), note: input.note, actor_id: user.id });
    if (error) throw mapDbError(error);
    revalidate();
    return { ok: true };
  },
});

/** Какой этап считать «двери изготовлены» (план цеха и ресурс деталей). */
export const setDoneStageAction = defineAction({
  name: "erp.workshop.doneStage",
  schema: workshopDoneStageSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data: stage, error: sErr } = await admin.from("pipeline_stages").select("code").eq("code", input.stageCode).is("archived_at", null).limit(1).maybeSingle();
    if (sErr) throw mapDbError(sErr);
    if (!stage) throw notFound();
    const { data, error } = await admin
      .from("settings")
      .update({ erp_workshop_done_stage: input.stageCode, updated_by: user.id })
      .eq("id", true)
      .eq("version", input.version)
      .select("version")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidate();
    revalidatePath("/erp");
    return { ok: true };
  },
});
