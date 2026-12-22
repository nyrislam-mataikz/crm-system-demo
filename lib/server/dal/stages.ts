import "server-only";
import { cache } from "react";
import { z } from "zod";
import { isColorKey, type ColorKey } from "@/lib/domain/stages";
import { mapDbError } from "../errors";
import { createUserClient } from "../supabase/user";

export type StageDTO = {
  id: string;
  pipelineId: string;
  code: string | null;
  name: string;
  colorKey: ColorKey;
  sort: number;
  kind: "open" | "won" | "lost";
  isSystem: boolean;
  archived: boolean;
  version: number;
};

export type LostReasonDTO = { id: string; name: string };

export type PipelineDTO = { id: string; code: string | null; name: string; isDefault: boolean };

/** Воронки: «Продажи» (основная) и «Цех». */
export const listPipelines = cache(async (): Promise<PipelineDTO[]> => {
  const db = await createUserClient();
  const { data, error } = await db.from("pipelines").select("id, code, name, is_default").is("archived_at", null).order("sort").order("name");
  if (error) throw mapDbError(error);
  return z
    .array(z.object({ id: z.uuid(), code: z.string().nullable(), name: z.string(), is_default: z.boolean() }))
    .parse(data ?? [])
    .map((p) => ({ id: p.id, code: p.code, name: p.name, isDefault: p.is_default }));
});

const stageRow = z.object({
  id: z.uuid(),
  pipeline_id: z.uuid(),
  code: z.string().nullable(),
  name: z.string(),
  color_key: z.string(),
  sort: z.number().int(),
  kind: z.enum(["open", "won", "lost"]),
  is_system: z.boolean(),
  archived_at: z.string().nullable(),
  version: z.number().int(),
});

/**
 * Этапы воронки по порядку: по умолчанию — основной («Продажи»); pipelineId — конкретной; all — всех воронок
 * (подписи этапов в ленте, чатах, карточке звонка). RLS: только руководитель и менеджеры.
 */
export const listStages = cache(
  async (options: { includeArchived?: boolean; pipelineId?: string; all?: boolean } = {}): Promise<StageDTO[]> => {
    const db = await createUserClient();
    let q = db
      .from("pipeline_stages")
      .select("id, pipeline_id, code, name, color_key, sort, kind, is_system, archived_at, version")
      .order("sort", { ascending: true });
    if (!options.all) {
      let pipelineId = options.pipelineId;
      if (!pipelineId) {
        const { data: pipeline, error: pErr } = await db.from("pipelines").select("id").eq("is_default", true).maybeSingle();
        if (pErr) throw mapDbError(pErr);
        if (!pipeline) return [];
        pipelineId = (pipeline as { id: string }).id;
      }
      q = q.eq("pipeline_id", pipelineId);
    }
    if (!options.includeArchived) q = q.is("archived_at", null);
    const { data, error } = await q;
    if (error) throw mapDbError(error);
    return z
      .array(stageRow)
      .parse(data ?? [])
      .map((r) => ({
        id: r.id,
        pipelineId: r.pipeline_id,
        code: r.code,
        name: r.name,
        colorKey: isColorKey(r.color_key) ? r.color_key : "slate",
        sort: r.sort,
        kind: r.kind,
        isSystem: r.is_system,
        archived: r.archived_at !== null,
        version: r.version,
      }));
  },
);

/** Ответственные для отбора в «Сделках» (руководитель): активные и отключённые — за отключёнными могут остаться сделки. */
export const listDealOwners = cache(async (): Promise<(StaffMemberDTO & { active: boolean })[]> => {
  const db = await createUserClient();
  const { data, error } = await db.from("profiles").select("id, full_name, role, active").in("role", ["admin", "manager"]).order("active", { ascending: false }).order("full_name");
  if (error) throw mapDbError(error);
  return z
    .array(z.object({ id: z.uuid(), full_name: z.string(), role: z.enum(["admin", "manager"]), active: z.boolean() }))
    .parse(data ?? [])
    .map((r) => ({ id: r.id, fullName: r.full_name, role: r.role, active: r.active }));
});

export const listLostReasons = cache(async (): Promise<LostReasonDTO[]> => {
  const db = await createUserClient();
  const { data, error } = await db.from("lost_reasons").select("id, name").is("archived_at", null).order("sort").order("name");
  if (error) throw mapDbError(error);
  return z
    .array(z.object({ id: z.uuid(), name: z.string() }))
    .parse(data ?? [])
    .filter((r) => r.name !== "Не указана (из amoCRM)");
});

export type StaffMemberDTO = { id: string; fullName: string; role: "admin" | "manager" | "measurer" };

/** Активные сотрудники (для выбора ответственного/исполнителя/замерщика). */
export const listActiveStaff = cache(async (): Promise<StaffMemberDTO[]> => {
  const db = await createUserClient();
  const { data, error } = await db.from("profiles").select("id, full_name, role").eq("active", true).order("full_name");
  if (error) throw mapDbError(error);
  return z
    .array(z.object({ id: z.uuid(), full_name: z.string(), role: z.enum(["admin", "manager", "measurer"]) }))
    .parse(data ?? [])
    .map((r) => ({ id: r.id, fullName: r.full_name, role: r.role }));
});
