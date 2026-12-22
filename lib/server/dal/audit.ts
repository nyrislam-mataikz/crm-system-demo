import "server-only";
import { z } from "zod";
import { canAdmin } from "@/lib/domain/policy";
import type { SessionUser } from "../auth";
import { forbidden, mapDbError } from "../errors";
import { createUserClient } from "../supabase/user";

export type AuditEntryDTO = {
  id: number;
  at: string;
  actorId: string | null;
  actorKind: string;
  action: string;
  table: string | null;
  recordId: string | null;
  changedFields: string[] | null;
  oldData: Record<string, unknown> | null;
  newData: Record<string, unknown> | null;
  meta: Record<string, unknown>;
};

export const AUDIT_TABLES = ["deals", "deal_payments", "contacts", "measurements", "profiles", "settings", "pipeline_stages", "tasks", "notes", "deal_files", "deal_extra_orders", "deal_door_wishes", "ai_settings", "ai_knowledge"] as const;

/** Журнал действий — только руководитель (RLS тоже пускает только admin с MFA). */
export async function listAudit(user: SessionUser, filters: { table?: string; page?: number }): Promise<{ items: AuditEntryDTO[]; hasMore: boolean }> {
  if (!canAdmin(user)) throw forbidden();
  const db = await createUserClient();
  const size = 50;
  const page = Math.max(0, filters.page ?? 0);
  let q = db
    .from("audit_log")
    .select("id, occurred_at, actor_id, actor_kind, action, table_name, record_id, changed_fields, old_data, new_data, meta")
    .order("occurred_at", { ascending: false })
    .range(page * size, page * size + size);
  if (filters.table === "events") q = q.is("table_name", null);
  else if (filters.table && (AUDIT_TABLES as readonly string[]).includes(filters.table)) q = q.eq("table_name", filters.table);
  const { data, error } = await q;
  if (error) throw mapDbError(error);
  const rows = z
    .array(
      z.object({
        id: z.number(),
        occurred_at: z.string(),
        actor_id: z.uuid().nullable(),
        actor_kind: z.string(),
        action: z.string(),
        table_name: z.string().nullable(),
        record_id: z.string().nullable(),
        changed_fields: z.array(z.string()).nullable(),
        old_data: z.record(z.string(), z.unknown()).nullable(),
        new_data: z.record(z.string(), z.unknown()).nullable(),
        meta: z.record(z.string(), z.unknown()),
      }),
    )
    .parse(data ?? [])
    .map((r) => ({
      id: r.id,
      at: r.occurred_at,
      actorId: r.actor_id,
      actorKind: r.actor_kind,
      action: r.action,
      table: r.table_name,
      recordId: r.record_id,
      changedFields: r.changed_fields,
      oldData: r.old_data,
      newData: r.new_data,
      meta: r.meta,
    }));
  return { items: rows.slice(0, size), hasMore: rows.length > size };
}
