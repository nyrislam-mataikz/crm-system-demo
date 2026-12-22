"use server";

import { startCallSchema } from "@/lib/validation/calls";
import { defineAction } from "@/lib/server/action";
import { assertDealAccess } from "@/lib/server/authz";
import { startCall } from "@/lib/server/calls/dial";

const STAFF = ["admin", "manager"] as const;

/** «Позвонить»: Sipuni звонит на телефон менеджера, затем соединяет с клиентом. */
export const startCallAction = defineAction({
  name: "calls.start",
  schema: startCallSchema,
  roles: STAFF,
  rateLimit: { scope: "call_start", max: 10, windowSec: 60 },
  handler: async (input, { user, requestId }) => {
    const deal = input.dealId ? await assertDealAccess(user, input.dealId, "send_message") : null;
    return startCall(user, { phone: input.phone, dealId: deal?.id ?? null }, requestId);
  },
});
