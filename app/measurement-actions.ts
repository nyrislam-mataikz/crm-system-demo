"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { bizWallTimeToUtc } from "@/lib/domain/dates";
import {
  cancelMeasurementSchema,
  completeMeasurementSchema,
  createMeasurementSchema,
  saveMeasurementFormSchema,
  scheduleMeasurementSchema,
} from "@/lib/validation/measurements";
import { defineAction } from "@/lib/server/action";
import { assertDealAccess, assertMeasurementAccess } from "@/lib/server/authz";
import { keepOwnDoorFiles } from "@/lib/server/deal-files";
import { mapDbError } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";

// Наряд на замер: создать, назначить замерщика, сохранить бланк, «Замер выполнен», отменить.
// Права: назначает и отменяет — руководитель или менеджер; бланк заполняет назначенный замерщик (или менеджер);
// «Выполнен» отмечает назначенный замерщик или руководитель (политика canMeasurement).

const STAFF = ["admin", "manager"] as const;
const ALL = ["admin", "manager", "measurer"] as const;

function revalidate(dealNumber?: number | null) {
  revalidatePath("/measurements");
  revalidatePath("/m");
  if (dealNumber) revalidatePath(`/deals/${dealNumber}`);
}

async function dealNumberOf(dealId: string, requestId: string): Promise<number | null> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data } = await admin.from("deals").select("number").eq("id", dealId).maybeSingle();
  return z.object({ number: z.number() }).nullable().parse(data)?.number ?? null;
}

export const createMeasurementAction = defineAction({
  name: "measurement.create",
  schema: createMeasurementSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "create_measurement");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_create_measurement", { p_actor: user.id, p_deal_id: deal.id });
    if (error) throw mapDbError(error);
    revalidate(deal.number);
    return { measurementId: z.uuid().parse(data) };
  },
});

export const scheduleMeasurementAction = defineAction({
  name: "measurement.schedule",
  schema: scheduleMeasurementSchema,
  roles: STAFF,
  rateLimit: { scope: "measurement_schedule", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const m = await assertMeasurementAccess(user, input.measurementId, "schedule");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_schedule_measurement", {
      p_actor: user.id,
      p_measurement_id: m.id,
      p_version: input.version,
      p_measurer_id: input.measurerId,
      // дата и время — по Алматы
      p_start: bizWallTimeToUtc(input.date, input.time).toISOString(),
      p_duration_min: input.durationMin,
      p_instructions: input.instructions ?? null,
      p_late_reason: input.lateReason ?? null,
    });
    if (error) throw mapDbError(error);
    revalidate(await dealNumberOf(m.dealId, requestId));
    return { version: z.number().int().parse(data) };
  },
});

export const cancelMeasurementAction = defineAction({
  name: "measurement.cancel",
  schema: cancelMeasurementSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const m = await assertMeasurementAccess(user, input.measurementId, "cancel");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.rpc("svc_cancel_measurement", { p_actor: user.id, p_measurement_id: m.id, p_version: input.version, p_reason: input.reason });
    if (error) throw mapDbError(error);
    revalidate(await dealNumberOf(m.dealId, requestId));
    return { ok: true };
  },
});

export const saveMeasurementFormAction = defineAction({
  name: "measurement.saveForm",
  schema: saveMeasurementFormSchema,
  roles: ALL,
  rateLimit: { scope: "measurement_form", max: 120, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const m = await assertMeasurementAccess(user, input.measurementId, "edit_header");
    // в дверях — только файлы, загруженные к этому замеру (удалённые из сделки и чужие — убираются)
    const doors = await keepOwnDoorFiles(m.id, input.doors, requestId);
    const h = input.header;
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_save_measurement_form", {
      p_actor: user.id,
      p_measurement_id: m.id,
      p_version: input.version,
      // явный перечень полей шапки (не «всё, что пришло»)
      p_header: {
        customer_name: h.customerName,
        customer_phone: h.customerPhone,
        city: h.city,
        address: h.address,
        form_date: h.formDate,
        production_term_days: h.productionTermDays,
        installation_required: h.installationRequired,
        measurer_notes: h.measurerNotes,
      },
      p_doors: doors,
    });
    if (error) throw mapDbError(error);
    revalidatePath(`/m/${m.id}`);
    revalidatePath(`/measurements/${m.id}`);
    return { version: z.number().int().parse(data) };
  },
});

export const completeMeasurementAction = defineAction({
  name: "measurement.complete",
  schema: completeMeasurementSchema,
  roles: ALL,
  handler: async (input, { user, requestId }) => {
    const m = await assertMeasurementAccess(user, input.measurementId, "complete");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.rpc("svc_complete_measurement", { p_actor: user.id, p_measurement_id: m.id, p_version: input.version });
    if (error) throw mapDbError(error);
    revalidate(await dealNumberOf(m.dealId, requestId));
    revalidatePath(`/m/${m.id}`);
    revalidatePath(`/measurements/${m.id}`);
    return { ok: true };
  },
});
