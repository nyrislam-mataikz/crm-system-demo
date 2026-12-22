import "server-only";
import { z } from "zod";
import { EXTRA_KINDS, type ExtraOrderDTO } from "@/lib/domain/extra-orders";
import { seesMoney } from "@/lib/domain/policy";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { mapDbError } from "../errors";
import { createUserClient } from "../supabase/user";

export type { ExtraOrderDTO };

const row = z.object({
  id: z.uuid(),
  kind: z.enum(EXTRA_KINDS),
  description: z.string(),
  // numeric из PostgREST приходит числом — переводим в строку с копейками, без float-арифметики дальше
  amount: z.union([z.string(), z.number()]).nullable(),
  created_by: z.uuid(),
  created_at: z.string(),
  version: z.number().int(),
  creator: z.object({ full_name: z.string() }).nullable(),
});

const SELECT = "id, kind, description, amount, created_by, created_at, version, creator:profiles!deal_extra_orders_created_by_fkey(full_name)";

const money = (v: string | number | null) => (v === null ? null : typeof v === "number" ? v.toFixed(2) : v);

/** Доп. заказы сделки по порядку добавления (RLS: видит тот, кто видит сделку). */
export async function listExtraOrders(user: SessionUser, dealId: string): Promise<ExtraOrderDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db.from("deal_extra_orders").select(SELECT).eq("deal_id", dealId).order("created_at").limit(200);
  if (error) throw mapDbError(error);
  return z
    .array(row)
    .parse(data ?? [])
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      description: r.description,
      // цех видит, что заказано, но не сумму
      amount: seesMoney(user) ? money(r.amount) : null,
      createdBy: r.created_by,
      creatorName: r.creator?.full_name ?? null,
      createdAt: r.created_at,
      version: r.version,
    }));
}
