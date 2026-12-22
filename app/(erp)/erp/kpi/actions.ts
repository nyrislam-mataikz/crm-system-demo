"use server";

import { revalidatePath } from "next/cache";
import { monthStart } from "@/lib/domain/erp";
import { defineAction } from "@/lib/server/action";
import { conflict, mapDbError, notFound } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { archivePlanSchema, createPlanSchema, updatePlanSchema } from "@/lib/validation/erp";

// Планы (KPI): только руководитель. Что допустимо по данным (один активный план на показатель, закрытый месяц
// не меняется, ступени по возрастанию) — проверяет база (CHECK + триггеры), здесь — права и вход.

function revalidate() {
  revalidatePath("/erp/kpi");
  revalidatePath("/erp/my-plan");
  revalidatePath("/erp/workshop");
  revalidatePath("/erp/payroll");
}

export const createPlanAction = defineAction({
  name: "erp.plan.create",
  schema: createPlanSchema,
  roles: ["admin"],
  rateLimit: { scope: "erp_plan", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    if (input.employeeId) {
      // план — только действующему сотруднику отдела продаж (не замерщику, не отключённому, не цеху)
      const { data: emp, error: empErr } = await admin.from("profiles").select("id").eq("id", input.employeeId).in("role", ["admin", "manager"]).eq("team", "sales").eq("active", true).maybeSingle();
      if (empErr) throw mapDbError(empErr);
      if (!emp) throw notFound();
    }
    const { data, error } = await admin
      .from("erp_plans")
      .insert({
        scope: input.scope,
        employee_id: input.employeeId,
        period_month: monthStart(input.month),
        metric: input.metric,
        door_kind: input.doorKind,
        target: input.target,
        title: input.title ?? null,
        tiers: input.tiers,
        created_by: user.id,
      })
      .select("id")
      .single();
    if (error) {
      if (error.code === "23505") throw conflict();
      throw mapDbError(error);
    }
    revalidate();
    return { id: data.id as string };
  },
});

export const updatePlanAction = defineAction({
  name: "erp.plan.update",
  schema: updatePlanSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("erp_plans")
      .update({ target: input.target, title: input.title ?? null, tiers: input.tiers })
      .eq("id", input.id)
      .eq("version", input.version)
      .is("archived_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) {
      const { data: exists } = await admin.from("erp_plans").select("id").eq("id", input.id).is("archived_at", null).maybeSingle();
      throw exists ? conflict() : notFound();
    }
    revalidate();
    return { ok: true };
  },
});

export const archivePlanAction = defineAction({
  name: "erp.plan.archive",
  schema: archivePlanSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("erp_plans")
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
