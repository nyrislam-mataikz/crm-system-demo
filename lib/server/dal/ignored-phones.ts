import "server-only";
import { z } from "zod";
import type { SessionUser } from "../auth";
import { forbidden, mapDbError } from "../errors";
import { createUserClient } from "../supabase/user";

/** Номер из списка «не заявки» (кроме телефонов сотрудников — они в профилях). */
export type IgnoredPhoneDTO = { id: string; phone: string; label: string };

export async function listIgnoredPhones(user: SessionUser): Promise<IgnoredPhoneDTO[]> {
  if (user.role !== "admin") throw forbidden();
  const db = await createUserClient();
  const { data, error } = await db.from("ignored_phones").select("id, phone_e164, label").order("created_at");
  if (error) throw mapDbError(error);
  return z
    .array(z.object({ id: z.uuid(), phone_e164: z.string(), label: z.string() }))
    .parse(data ?? [])
    .map((r) => ({ id: r.id, phone: r.phone_e164, label: r.label }));
}
