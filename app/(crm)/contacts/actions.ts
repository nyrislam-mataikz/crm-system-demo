"use server";

import { revalidatePath } from "next/cache";
import { searchSchema, updateContactSchema } from "@/lib/validation/contacts";
import { defineAction } from "@/lib/server/action";
import { assertContactAccess } from "@/lib/server/authz";
import { AppError, conflict, mapDbError } from "@/lib/server/errors";
import { search } from "@/lib/server/dal/contacts";
import { createAdminClient } from "@/lib/server/supabase/admin";

const STAFF = ["admin", "manager"] as const;

export const updateContactAction = defineAction({
  name: "contacts.update",
  schema: updateContactSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const contact = await assertContactAccess(user, input.contactId, "edit");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("contacts")
      .update({
        full_name: input.fullName,
        phone_e164: input.phone,
        city: input.city,
        address: input.address,
        company_name: input.companyName,
        email: input.email,
        note: input.note,
      })
      .eq("id", contact.id)
      .eq("version", input.version)
      .select("version")
      .maybeSingle();
    if (error) {
      if (error.code === "23505") throw new AppError("conflict", "Этот телефон уже указан у другого клиента.");
      throw mapDbError(error);
    }
    if (!data) throw conflict();
    revalidatePath(`/contacts/${contact.id}`);
    revalidatePath("/contacts");
    return { version: (data as { version: number }).version };
  },
});

/** Поиск через POST: имя и телефон клиента не попадают в адрес страницы и логи прокси. */
export const searchAction = defineAction({
  name: "search",
  schema: searchSchema,
  roles: STAFF,
  rateLimit: { scope: "search", max: 120, windowSec: 60 },
  handler: async (input, { user }) => search(user, input.q),
});
