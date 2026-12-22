import "server-only";
import { z } from "zod";
import { canAdmin, type Role } from "@/lib/domain/policy";
import type { SessionUser } from "../auth";
import { forbidden, mapDbError } from "../errors";
import { createAdminClient } from "../supabase/admin";

export type TeamMemberDTO = {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  team: "sales" | "workshop";
  autoAssign: boolean;
  canReversePayments: boolean;
  /** Видит все карточки воронки «Цех» / «Продажи» (руководитель — всегда, без галочек). */
  seesWorkshopDeals: boolean;
  seesSalesDeals: boolean;
  active: boolean;
  /** Когда отключили (ISO), если отключён. */
  deactivatedAt: string | null;
  /** Открытые сделки на сотруднике (не в архиве) — сколько передать при уходе или на больничный. */
  openDeals: number;
  phone: string | null;
  telegramLinked: boolean;
  mustChangePassword: boolean;
  version: number;
  createdAt: string;
};

const row = z.object({
  id: z.uuid(),
  full_name: z.string(),
  email: z.string(),
  role: z.enum(["admin", "manager", "measurer"]),
  team: z.enum(["sales", "workshop"]),
  auto_assign: z.boolean(),
  can_reverse_payments: z.boolean(),
  sees_workshop_deals: z.boolean(),
  sees_sales_deals: z.boolean(),
  active: z.boolean(),
  deactivated_at: z.string().nullable(),
  phone_e164: z.string().nullable(),
  telegram_linked_at: z.string().nullable(),
  must_change_password: z.boolean(),
  version: z.number().int(),
  created_at: z.string(),
});

/**
 * Список команды для руководителя. Почта сотрудников не выдана роли authenticated,
 * поэтому читаем через admin-клиент — только после явной проверки canAdmin.
 */
export async function listTeam(user: SessionUser, requestId: string): Promise<TeamMemberDTO[]> {
  if (!canAdmin(user)) throw forbidden();
  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
  const { data, error } = await admin
    .from("profiles")
    .select("id, full_name, email, role, team, auto_assign, can_reverse_payments, sees_workshop_deals, sees_sales_deals, active, deactivated_at, phone_e164, telegram_linked_at, must_change_password, version, created_at")
    .order("active", { ascending: false })
    .order("full_name", { ascending: true })
    .limit(500);
  if (error) throw mapDbError(error);
  const rows = z.array(row).parse(data ?? []);
  // открытые сделки — точным подсчётом по каждому, кто может их вести (сотрудников немного)
  const openDeals = new Map(
    await Promise.all(
      rows
        .filter((r) => r.role !== "measurer")
        .map(async (r) => {
          const { count, error: cErr } = await admin.from("deals").select("id", { count: "exact", head: true }).eq("owner_id", r.id).eq("status", "open").is("archived_at", null);
          if (cErr) throw mapDbError(cErr);
          return [r.id, count ?? 0] as const;
        }),
    ),
  );
  return rows
    .map((r) => ({
      id: r.id,
      fullName: r.full_name,
      email: r.email,
      role: r.role,
      team: r.team,
      autoAssign: r.auto_assign,
      canReversePayments: r.can_reverse_payments,
      seesWorkshopDeals: r.sees_workshop_deals,
      seesSalesDeals: r.sees_sales_deals,
      active: r.active,
      deactivatedAt: r.deactivated_at,
      openDeals: openDeals.get(r.id) ?? 0,
      phone: r.phone_e164,
      telegramLinked: r.telegram_linked_at !== null,
      mustChangePassword: r.must_change_password,
      version: r.version,
      createdAt: r.created_at,
    }));
}
