"use server";

import { revalidatePath } from "next/cache";
import { updatePriceRuleSchema } from "@/lib/validation/quotes";
import { defineAction } from "@/lib/server/action";
import { conflict, mapDbError } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";

/** Цена, подпись и «в прайсе/убрано» — всё остальное в строке прайса неизменно (по коду считает программа). */
export const updatePriceRuleAction = defineAction({
  name: "pricing.update",
  schema: updatePriceRuleSchema,
  roles: ["admin"],
  rateLimit: { scope: "pricing_update", max: 120, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("quote_price_rules")
      .update({ price: input.price, label: input.label, active: input.active, updated_by: user.id })
      .eq("id", input.ruleId)
      .eq("version", input.version)
      .select("version")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidatePath("/admin/pricing");
    return { version: data.version as number };
  },
});
