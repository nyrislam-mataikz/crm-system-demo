"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { defineAction } from "@/lib/server/action";
import { mapDbError } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { uuid } from "@/lib/validation/common";

// Смена: «Начать смену» / «Закончить смену». Себе — менеджер и руководитель; другому — только руководитель
// (например, менеджер ушёл домой и забыл закончить). Каждое изменение пишется в журнал (триггер аудита shift_days).
// Опоздание считает база по времени первого «Начать смену» за день.

async function setShift(actorId: string, profileId: string, on: boolean, requestId: string): Promise<boolean> {
  const admin = createAdminClient({ actorId, actorKind: "user", requestId });
  const { data, error } = await admin.rpc("svc_set_shift", { p_actor: actorId, p_profile: profileId, p_on: on });
  if (error) throw mapDbError(error);
  revalidatePath("/", "layout");
  return z.boolean().parse(data);
}

export const setMyShiftAction = defineAction({
  name: "shift.setMine",
  schema: z.strictObject({ on: z.boolean() }),
  roles: ["admin", "manager"],
  rateLimit: { scope: "shift", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }) => ({ onShift: await setShift(user.id, user.id, input.on, requestId) }),
});

export const setShiftAction = defineAction({
  name: "shift.set",
  schema: z.strictObject({ userId: uuid, on: z.boolean() }),
  roles: ["admin"],
  rateLimit: { scope: "shift_admin", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => ({ onShift: await setShift(user.id, input.userId, input.on, requestId) }),
});
