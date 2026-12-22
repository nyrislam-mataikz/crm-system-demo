import "server-only";
import { z } from "zod";
import { parseDoors, type Door } from "@/lib/domain/measurement-form";
import { canMeasurement } from "@/lib/domain/policy";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { forbidden, mapDbError, notFound } from "../errors";
import { createUserClient } from "../supabase/user";

// Замеры — чтение от имени пользователя (RLS): руководитель и менеджеры — все, замерщик — свои назначенные.
// Замерщику сделки и клиенты не видны: всё нужное для выезда — в самом замере (шапка бланка).

export type MeasurementStatus = "pending" | "scheduled" | "done" | "cancelled";

export type MeasurementDTO = {
  id: string;
  dealId: string;
  dealNumber: number | null;
  status: MeasurementStatus;
  dueOn: string | null;
  measurerId: string | null;
  measurerName: string | null;
  scheduledStart: string | null;
  durationMin: number;
  instructions: string | null;
  lat: number | null;
  lng: number | null;
  header: {
    customerName: string | null;
    customerPhone: string | null;
    city: string | null;
    address: string | null;
    formDate: string | null;
    doorsCount: number | null;
    productionTermDays: number | null;
    installationRequired: boolean | null;
    measurerNotes: string | null;
  };
  doors: Door[];
  isLateScheduled: boolean;
  lateReason: string | null;
  completedLate: boolean | null;
  doneAt: string | null;
  cancelReason: string | null;
  version: number;
};

const row = z.object({
  id: z.uuid(),
  deal_id: z.uuid(),
  deal_number: z.number().nullable(),
  status: z.enum(["pending", "scheduled", "done", "cancelled"]),
  due_on: z.string().nullable(),
  measurer_id: z.uuid().nullable(),
  scheduled_start: z.string().nullable(),
  duration_min: z.number().int(),
  instructions: z.string().nullable(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  customer_name: z.string().nullable(),
  customer_phone: z.string().nullable(),
  city: z.string().nullable(),
  address: z.string().nullable(),
  form_date: z.string().nullable(),
  doors_count: z.number().int().nullable(),
  production_term_days: z.number().int().nullable(),
  installation_required: z.boolean().nullable(),
  measurer_notes: z.string().nullable(),
  doors: z.unknown(),
  is_late_scheduled: z.boolean(),
  late_reason: z.string().nullable(),
  completed_late: z.boolean().nullable(),
  done_at: z.string().nullable(),
  cancel_reason: z.string().nullable(),
  version: z.number().int(),
  measurer: z.object({ full_name: z.string() }).nullable(),
});

const SELECT =
  "id, deal_id, deal_number, status, due_on, measurer_id, scheduled_start, duration_min, instructions, lat, lng, customer_name, " +
  "customer_phone, city, address, form_date, doors_count, production_term_days, installation_required, measurer_notes, doors, " +
  "is_late_scheduled, late_reason, completed_late, done_at, cancel_reason, version, measurer:profiles!measurements_measurer_id_fkey(full_name)";

function toDTO(r: z.infer<typeof row>): MeasurementDTO {
  return {
    id: r.id,
    dealId: r.deal_id,
    dealNumber: r.deal_number,
    status: r.status,
    dueOn: r.due_on,
    measurerId: r.measurer_id,
    measurerName: r.measurer?.full_name ?? null,
    scheduledStart: r.scheduled_start,
    durationMin: r.duration_min,
    instructions: r.instructions,
    lat: r.lat,
    lng: r.lng,
    header: {
      customerName: r.customer_name,
      customerPhone: r.customer_phone,
      city: r.city,
      address: r.address,
      formDate: r.form_date,
      doorsCount: r.doors_count,
      productionTermDays: r.production_term_days,
      installationRequired: r.installation_required,
      measurerNotes: r.measurer_notes,
    },
    doors: parseDoors(r.doors),
    isLateScheduled: r.is_late_scheduled,
    lateReason: r.late_reason,
    completedLate: r.completed_late,
    doneAt: r.done_at,
    cancelReason: r.cancel_reason,
    version: r.version,
  };
}

export async function getMeasurement(user: SessionUser, id: string): Promise<MeasurementDTO> {
  const db = await createUserClient();
  const { data, error } = await db.from("measurements").select(SELECT).eq("id", id).maybeSingle();
  if (error) throw mapDbError(error);
  const r = row.safeParse(data);
  if (!r.success) throw notFound();
  const m = toDTO(r.data);
  if (!canMeasurement(user, "view", { measurer_id: m.measurerId, status: m.status })) throw forbidden();
  return m;
}

/** Выезды замерщика: назначенные (по времени) и выполненные за 2 недели. */
export async function listMyVisits(user: SessionUser): Promise<MeasurementDTO[]> {
  const db = await createUserClient();
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const { data, error } = await db
    .from("measurements")
    .select(SELECT)
    .eq("measurer_id", user.id)
    .or(`status.eq.scheduled,and(status.eq.done,done_at.gt."${since}")`)
    .order("scheduled_start", { ascending: true })
    .limit(100);
  if (error) throw mapDbError(error);
  return z.array(row).parse(data ?? []).map(toDTO);
}

export type MeasurementListItem = MeasurementDTO & { contactName: string | null; contactPhone: string | null; dealAddress: string | null };

export type MeasurementFilter = "pending" | "scheduled" | "done";

/** Список замеров для менеджеров: ждут назначения (по сроку), назначены (по времени), выполнены (последние). */
export async function listMeasurements(user: SessionUser, filter: MeasurementFilter): Promise<MeasurementListItem[]> {
  assertStaff(user);
  const db = await createUserClient();
  let q = db
    .from("measurements")
    .select(`${SELECT}, deal:deals!measurements_deal_id_fkey(number, address, contact:contacts(full_name, phone_e164))`)
    .eq("status", filter);
  q =
    filter === "pending"
      ? q.order("due_on", { ascending: true, nullsFirst: false })
      : filter === "scheduled"
        ? q.order("scheduled_start", { ascending: true })
        : q.order("done_at", { ascending: false });
  const { data, error } = await q.limit(200);
  if (error) throw mapDbError(error);
  const withDeal = row.extend({
    deal: z.object({ number: z.number(), address: z.string().nullable(), contact: z.object({ full_name: z.string(), phone_e164: z.string().nullable() }).nullable() }).nullable(),
  });
  return z
    .array(withDeal)
    .parse(data ?? [])
    .map((r) => ({
      ...toDTO(r),
      dealNumber: r.deal_number ?? r.deal?.number ?? null,
      contactName: r.deal?.contact?.full_name || null,
      contactPhone: r.deal?.contact?.phone_e164 ?? null,
      dealAddress: r.deal?.address ?? null,
    }));
}

/** Сколько замеров ждут назначения и назначено — для вкладок списка. */
export async function countMeasurements(user: SessionUser): Promise<{ pending: number; scheduled: number }> {
  assertStaff(user);
  const db = await createUserClient();
  const count = (status: MeasurementFilter) => db.from("measurements").select("id", { count: "exact", head: true }).eq("status", status);
  const [p, s] = await Promise.all([count("pending"), count("scheduled")]);
  if (p.error) throw mapDbError(p.error);
  if (s.error) throw mapDbError(s.error);
  return { pending: p.count ?? 0, scheduled: s.count ?? 0 };
}

/** Замерщики для выбора при назначении. */
export async function listMeasurers(user: SessionUser): Promise<{ id: string; name: string }[]> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db.from("profiles").select("id, full_name, role, active").eq("role", "measurer").eq("active", true).order("full_name");
  if (error) throw mapDbError(error);
  return z
    .array(z.object({ id: z.uuid(), full_name: z.string(), role: z.string(), active: z.boolean() }))
    .parse(data ?? [])
    .map((p) => ({ id: p.id, name: p.full_name }));
}
