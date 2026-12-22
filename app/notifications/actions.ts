"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { defineAction } from "@/lib/server/action";
import { mapDbError } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";

// Отметить напоминания прочитанными: только свои (id пользователя — из сессии, не из ввода).

export const markNotificationsReadAction = defineAction({
  name: "notifications.markRead",
  schema: z.strictObject({ ids: z.array(z.int().positive()).min(1).max(200).nullable() }),
  roles: ["admin", "manager", "measurer"] as const,
  rateLimit: { scope: "notifications_read", max: 120, windowSec: 60 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_mark_notifications_read", { p_user: user.id, p_ids: input.ids });
    if (error) throw mapDbError(error);
    revalidatePath("/notifications");
    return { marked: z.number().int().parse(data) };
  },
});
