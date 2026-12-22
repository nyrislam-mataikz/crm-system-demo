import "server-only";
import { cache } from "react";
import { z } from "zod";
import { bizToday } from "@/lib/domain/dates";
import { shiftState, type ShiftState } from "@/lib/domain/shift";
import type { SessionUser } from "../auth";
import { mapDbError } from "../errors";
import { createUserClient } from "../supabase/user";

// Смены за день (shift_days): кто сегодня начал смену, во сколько, опоздал ли. Читается от имени пользователя —
// смены команды видят руководитель и менеджеры (RLS).

const row = z.object({ profile_id: z.uuid(), day: z.string(), started_at: z.string(), late: z.boolean(), ended_at: z.string().nullable() });
const SELECT = "profile_id, day, started_at, late, ended_at";
const toState = (r: z.infer<typeof row>, now: Date) => shiftState({ day: r.day, startedAt: r.started_at, late: r.late, endedAt: r.ended_at }, now);

/** Моя смена сегодня: inRotation — я в круге новых заявок («Получает новые заявки» в «Команде», отдел «Продажи»). */
export const getMyShift = cache(async (user: SessionUser): Promise<ShiftState & { inRotation: boolean }> => {
  const db = await createUserClient();
  const [me, shift] = await Promise.all([
    db.from("profiles").select("auto_assign, team").eq("id", user.id).maybeSingle(),
    db.from("shift_days").select(SELECT).eq("profile_id", user.id).eq("day", bizToday()).maybeSingle(),
  ]);
  if (me.error) throw mapDbError(me.error);
  if (shift.error) throw mapDbError(shift.error);
  const p = z.object({ auto_assign: z.boolean(), team: z.string() }).nullable().parse(me.data);
  const r = row.nullable().parse(shift.data);
  return {
    inRotation: Boolean(p?.auto_assign && p.team === "sales" && (user.role === "admin" || user.role === "manager")),
    ...(r ? toState(r, new Date()) : shiftState(null)),
  };
});

/** Смены всех сотрудников сегодня (для «Команды»): id → на смене ли, с какого времени, опоздал ли. */
export async function listShiftsToday(): Promise<Map<string, ShiftState>> {
  const db = await createUserClient();
  const { data, error } = await db.from("shift_days").select(SELECT).eq("day", bizToday()).limit(500);
  if (error) throw mapDbError(error);
  const now = new Date();
  return new Map(z.array(row).parse(data ?? []).map((r) => [r.profile_id, toState(r, now)]));
}
