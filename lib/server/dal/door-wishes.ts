import "server-only";
import { z } from "zod";
import { parseWishDoor, type DoorWishDTO } from "@/lib/domain/door-wishes";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { mapDbError } from "../errors";
import { createUserClient } from "../supabase/user";

export type { DoorWishDTO };

const row = z.object({
  id: z.uuid(),
  qty: z.number().int(),
  spec: z.unknown(),
  created_by: z.uuid(),
  updated_at: z.string(),
  version: z.number().int(),
  creator: z.object({ full_name: z.string() }).nullable(),
});

const SELECT = "id, qty, spec, created_by, updated_at, version, creator:profiles!deal_door_wishes_created_by_fkey(full_name)";

/** Пожелания клиента по дверям в порядке записи (RLS: видит тот, кто видит сделку). */
export async function listDoorWishes(user: SessionUser, dealId: string): Promise<DoorWishDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db.from("deal_door_wishes").select(SELECT).eq("deal_id", dealId).order("created_at").limit(200);
  if (error) throw mapDbError(error);
  return z
    .array(row)
    .parse(data ?? [])
    .map((r) => ({
      id: r.id,
      qty: r.qty,
      door: parseWishDoor(r.spec),
      createdBy: r.created_by,
      creatorName: r.creator?.full_name ?? null,
      updatedAt: r.updated_at,
      version: r.version,
    }));
}
