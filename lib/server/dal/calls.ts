import "server-only";
import { z } from "zod";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { mapDbError, notFound } from "../errors";
import { createAdminClient } from "../supabase/admin";
import { createUserClient } from "../supabase/user";

// Звонки — чтение от имени пользователя (RLS: руководитель и менеджеры). Ссылка на запись у АТС наружу не уходит:
// запись слушают только через /api/calls/[id]/recording (подписанная ссылка на 2 минуты).

export type CallResult = "answered" | "missed" | "no_answer" | "busy" | "failed";

export type CallDTO = {
  id: string;
  direction: "in" | "out";
  origin: "phone" | "crm";
  status: "active" | "ended";
  result: CallResult | null;
  clientPhone: string | null;
  clientName: string | null;
  contactId: string | null;
  dealId: string | null;
  dealNumber: number | null;
  dealStageId: string | null;
  dealOwnerId: string | null;
  dealCreated: boolean;
  employeeId: string | null;
  employeeName: string | null;
  employeeExt: string | null;
  ringingExts: string[];
  lineNumber: string | null;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  talkSeconds: number | null;
  recording: "none" | "pending" | "stored" | "failed" | "too_large" | "rejected" | "expired";
};

const callRow = z.object({
  id: z.uuid(),
  direction: z.enum(["in", "out"]),
  origin: z.enum(["phone", "crm"]),
  status: z.enum(["active", "ended"]),
  result: z.enum(["answered", "missed", "no_answer", "busy", "failed"]).nullable(),
  client_phone: z.string().nullable(),
  contact_id: z.uuid().nullable(),
  deal_id: z.uuid().nullable(),
  deal_created: z.boolean(),
  employee_id: z.uuid().nullable(),
  employee_ext: z.string().nullable(),
  ringing_exts: z.array(z.string()),
  line_number: z.string().nullable(),
  started_at: z.string(),
  answered_at: z.string().nullable(),
  ended_at: z.string().nullable(),
  talk_seconds: z.number().int().nullable(),
  recording_status: z.enum(["none", "pending", "stored", "failed", "too_large", "rejected", "expired"]),
  contact: z.object({ full_name: z.string() }).nullable(),
  deal: z.object({ number: z.number(), stage_id: z.uuid(), owner_id: z.uuid().nullable() }).nullable(),
  employee: z.object({ full_name: z.string() }).nullable(),
});

export const CALL_SELECT =
  "id, direction, origin, status, result, client_phone, contact_id, deal_id, deal_created, employee_id, employee_ext, ringing_exts, " +
  "line_number, started_at, answered_at, ended_at, talk_seconds, recording_status, contact:contacts(full_name), " +
  "deal:deals(number, stage_id, owner_id), employee:profiles!calls_employee_id_fkey(full_name)";

export function toCall(r: z.infer<typeof callRow>): CallDTO {
  return {
    id: r.id,
    direction: r.direction,
    origin: r.origin,
    status: r.status,
    result: r.result,
    clientPhone: r.client_phone,
    clientName: r.contact?.full_name || null,
    contactId: r.contact_id,
    dealId: r.deal_id,
    dealNumber: r.deal?.number ?? null,
    dealStageId: r.deal?.stage_id ?? null,
    dealOwnerId: r.deal?.owner_id ?? null,
    dealCreated: r.deal_created,
    employeeId: r.employee_id,
    employeeName: r.employee?.full_name ?? null,
    employeeExt: r.employee_ext,
    ringingExts: r.ringing_exts,
    lineNumber: r.line_number,
    startedAt: r.started_at,
    answeredAt: r.answered_at,
    endedAt: r.ended_at,
    talkSeconds: r.talk_seconds,
    recording: r.recording_status,
  };
}

export function parseCalls(data: unknown): CallDTO[] {
  return z.array(callRow).parse(data ?? []).map(toCall);
}

/** Внутренний номер сотрудника в Sipuni (колонка не выдана браузерной роли — читаем сервером). */
export async function myExtension(user: SessionUser, requestId: string): Promise<string | null> {
  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
  const { data, error } = await admin.from("profiles").select("sipuni_ext").eq("id", user.id).maybeSingle();
  if (error) throw mapDbError(error);
  return z.object({ sipuni_ext: z.string().nullable() }).nullable().parse(data)?.sipuni_ext ?? null;
}

/**
 * Звонки, которые сейчас касаются сотрудника: звонит его телефон или он разговаривает.
 * Если АТС не прислала завершение, карточка не висит: неотвеченный звонок — не дольше 3 минут, разговор — 3 часов
 * (а фоновая задача закрывает такие звонки и в журнале).
 */
export async function listActiveCalls(user: SessionUser, ext: string | null): Promise<CallDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  const mine = [`employee_id.eq.${user.id}`];
  if (ext) mine.push(`ringing_exts.cs.{${ext}}`);
  const ringingSince = new Date(Date.now() - 3 * 60_000).toISOString();
  const { data, error } = await db
    .from("calls")
    .select(CALL_SELECT)
    .eq("status", "active")
    .gt("started_at", new Date(Date.now() - 3 * 3600_000).toISOString())
    .or(mine.join(","))
    .or(`answered_at.not.is.null,started_at.gt."${ringingSince}"`)
    .order("started_at", { ascending: false })
    .limit(5);
  if (error) throw mapDbError(error);
  return parseCalls(data);
}

export async function listDealCalls(user: SessionUser, dealId: string): Promise<CallDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db.from("calls").select(CALL_SELECT).eq("deal_id", dealId).order("started_at", { ascending: false }).limit(200);
  if (error) throw mapDbError(error);
  return parseCalls(data);
}

export async function listContactCalls(user: SessionUser, contactId: string): Promise<CallDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db.from("calls").select(CALL_SELECT).eq("contact_id", contactId).order("started_at", { ascending: false }).limit(100);
  if (error) throw mapDbError(error);
  return parseCalls(data);
}

/** Запись разговора для выдачи по подписанной ссылке (путь в хранилище наружу не уходит). */
export async function getCallRecording(user: SessionUser, callId: string): Promise<{ path: string; mime: string | null; startedAt: string } | null> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db.from("calls").select("id, recording_status, recording_path, recording_mime, started_at").eq("id", callId).maybeSingle();
  if (error) throw mapDbError(error);
  const r = z
    .object({ id: z.uuid(), recording_status: z.string(), recording_path: z.string().nullable(), recording_mime: z.string().nullable(), started_at: z.string() })
    .safeParse(data);
  if (!r.success) throw notFound();
  if (r.data.recording_status !== "stored" || !r.data.recording_path) return null;
  return { path: r.data.recording_path, mime: r.data.recording_mime, startedAt: r.data.started_at };
}

export type ExtensionDTO = { id: string; fullName: string; role: "admin" | "manager" | "measurer"; active: boolean; ext: string | null; version: number };

/** Сотрудники и их внутренние номера — для руководителя. */
export async function listExtensions(user: SessionUser, requestId: string): Promise<ExtensionDTO[]> {
  if (user.role !== "admin" || user.aal !== "aal2") throw notFound();
  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
  const { data, error } = await admin.from("profiles").select("id, full_name, role, active, sipuni_ext, version").neq("role", "measurer").order("full_name");
  if (error) throw mapDbError(error);
  return z
    .array(z.object({ id: z.uuid(), full_name: z.string(), role: z.enum(["admin", "manager", "measurer"]), active: z.boolean(), sipuni_ext: z.string().nullable(), version: z.number().int() }))
    .parse(data ?? [])
    .map((p) => ({ id: p.id, fullName: p.full_name, role: p.role, active: p.active, ext: p.sipuni_ext, version: p.version }));
}

/**
 * Ответственный за клиента — для «умной переадресации» Sipuni (функция схемы «HTTP-запрос»): входящий звонок
 * сначала идёт менеджеру открытой сделки клиента. null — клиента нет или у сделки нет ответственного с внутренним номером.
 */
export async function responsibleForPhone(phone: string, requestId: string): Promise<{ ext: string; clientName: string; dealNumber: number } | null> {
  const admin = createAdminClient({ actorId: null, actorKind: "webhook", requestId });
  const { data: contacts, error } = await admin
    .from("contacts")
    .select("id, full_name")
    .or(`phone_e164.eq.${phone},phones_extra.cs.{${phone}}`)
    .is("archived_at", null)
    .limit(5);
  if (error) throw mapDbError(error);
  const list = z.array(z.object({ id: z.uuid(), full_name: z.string() })).parse(contacts ?? []);
  if (!list.length) return null;
  const { data: deals, error: dErr } = await admin
    .from("deals")
    .select("number, contact_id, owner:profiles!deals_owner_id_fkey(sipuni_ext, active)")
    .in(
      "contact_id",
      list.map((c) => c.id),
    )
    .eq("status", "open")
    .is("archived_at", null)
    .not("owner_id", "is", null)
    .order("updated_at", { ascending: false })
    .limit(5);
  if (dErr) throw mapDbError(dErr);
  for (const d of z
    .array(z.object({ number: z.number(), contact_id: z.uuid(), owner: z.object({ sipuni_ext: z.string().nullable(), active: z.boolean() }).nullable() }))
    .parse(deals ?? [])) {
    if (d.owner?.active && d.owner.sipuni_ext) {
      return { ext: d.owner.sipuni_ext, clientName: list.find((c) => c.id === d.contact_id)?.full_name ?? "", dealNumber: d.number };
    }
  }
  return null;
}

export type CallerLookup = { contactId: string; name: string; dealNumber: number | null; dealTitle: string | null };

/** Кто звонит или кому звоним — для окна звонилки: клиент и его открытая сделка (права — как у сотрудника, через RLS). */
export async function lookupCaller(user: SessionUser, phone: string): Promise<CallerLookup | null> {
  assertStaff(user);
  const db = await createUserClient();
  const { data: contacts, error } = await db
    .from("contacts")
    .select("id, full_name")
    .or(`phone_e164.eq.${phone},phones_extra.cs.{${phone}}`)
    .is("archived_at", null)
    .limit(5);
  if (error) throw mapDbError(error);
  const list = z.array(z.object({ id: z.uuid(), full_name: z.string() })).parse(contacts ?? []);
  const first = list[0];
  if (!first) return null;
  const { data: deals, error: dErr } = await db
    .from("deals")
    .select("number, title, contact_id")
    .in(
      "contact_id",
      list.map((c) => c.id),
    )
    .eq("status", "open")
    .is("archived_at", null)
    .order("updated_at", { ascending: false })
    .limit(1);
  if (dErr) throw mapDbError(dErr);
  const deal = z.array(z.object({ number: z.number(), title: z.string().nullable(), contact_id: z.uuid() })).parse(deals ?? [])[0];
  const contact = list.find((c) => c.id === deal?.contact_id) ?? first;
  return { contactId: contact.id, name: contact.full_name, dealNumber: deal?.number ?? null, dealTitle: deal?.title ?? null };
}
