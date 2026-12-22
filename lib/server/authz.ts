import "server-only";
import { z } from "zod";
import {
  canContact,
  canDeal,
  canMeasurement,
  canTask,
  effectiveRole,
  type ContactAction,
  type DealAction,
  type DealFacts,
  type MeasurementAction,
  type TaskAction,
} from "@/lib/domain/policy";
import type { SessionUser } from "./auth";
import { sharedPoolOpen } from "./dal/shared-pool";
import { forbidden, mapDbError, notFound } from "./errors";
import { getRequestId } from "./request";
import { createAdminClient } from "./supabase/admin";
import { createUserClient } from "./supabase/user";
import { isWaRequest } from "./wa-host";

// Доступ к конкретному объекту: объект грузится от имени пользователя (RLS доказывает, что он его видит —
// иначе 404, без подсказки, существует ли объект), затем политика роли решает, можно ли это действие.

export function assertStaff(user: SessionUser): void {
  const role = effectiveRole(user);
  if (role !== "admin" && role !== "manager") throw forbidden();
}

const dealFactsRow = z.object({
  id: z.uuid(),
  number: z.number(),
  owner_id: z.uuid().nullable(),
  status: z.enum(["open", "won", "lost"]),
  archived_at: z.string().nullable(),
  version: z.number().int(),
  shared: z.boolean(),
});

export type DealAuthz = DealFacts & { id: string; number: number; version: number };

async function loadDealFacts(by: { id: string } | { number: number }): Promise<DealAuthz> {
  const db = await createUserClient();
  let q = db.from("deals").select("id, number, owner_id, status, archived_at, version, shared");
  q = "id" in by ? q.eq("id", by.id) : q.eq("number", by.number);
  const { data, error } = await q.maybeSingle();
  if (error) throw mapDbError(error);
  const row = dealFactsRow.safeParse(data);
  if (!row.success) throw notFound();

  const [{ data: fin, error: finErr }, pool] = await Promise.all([
    db.from("deal_financials").select("has_prepayment").eq("deal_id", row.data.id).maybeSingle(),
    row.data.shared ? sharedPoolOpen() : Promise.resolve(false),
  ]);
  if (finErr) throw mapDbError(finErr);

  return {
    id: row.data.id,
    number: row.data.number,
    version: row.data.version,
    owner_id: row.data.owner_id,
    status: row.data.status,
    archived: row.data.archived_at !== null,
    has_prepayment: Boolean((fin as { has_prepayment?: boolean } | null)?.has_prepayment),
    shared: row.data.shared && pool,
  };
}

export async function assertDealAccess(user: SessionUser, dealId: string, action: DealAction): Promise<DealAuthz> {
  const facts = await loadDealFacts({ id: dealId });
  if (!canDeal(user, action, facts)) throw forbidden();
  return facts;
}

export async function assertDealAccessByNumber(user: SessionUser, number: number, action: DealAction): Promise<DealAuthz> {
  const facts = await loadDealFacts({ number });
  if (!canDeal(user, action, facts)) throw forbidden();
  return facts;
}

// ── Чаты (Wazzup) ──

const threadRow = z.object({
  id: z.uuid(),
  channel_id: z.uuid(),
  contact_id: z.uuid(),
  deal_id: z.uuid().nullable(),
  chat_type: z.string(),
  channel: z.object({ transport: z.string() }),
});

export type ThreadAuthz = {
  id: string;
  channelId: string;
  contactId: string;
  dealId: string | null;
  chatType: string;
  transport: string;
  deal: DealAuthz | null;
};

/**
 * Чат виден через RLS (иначе 404); писать клиенту можно, если сделка чата не в архиве. На адресе WhatsApp для
 * менеджеров (wa.demo-crm.example, решение заказчика 18.11) любой сотрудник видит и пишет в любой чат компании — как с общего
 * телефона; роль уже проверена, сделку в архиве и там не трогаем.
 */
export async function assertThreadAccess(user: SessionUser, threadId: string, action: "view" | "send"): Promise<ThreadAuthz> {
  assertStaff(user);
  if (await isWaRequest()) return companyThreadAccess(user, threadId, action);
  const db = await createUserClient();
  const { data, error } = await db
    .from("chat_threads")
    .select("id, channel_id, contact_id, deal_id, chat_type, channel:chat_channels(transport)")
    .eq("id", threadId)
    .maybeSingle();
  if (error) throw mapDbError(error);
  const row = threadRow.safeParse(data);
  if (!row.success) throw notFound();
  const deal = row.data.deal_id ? await loadDealFacts({ id: row.data.deal_id }) : null;
  if (action === "send" && deal && !canDeal(user, "send_message", deal)) throw forbidden();
  return {
    id: row.data.id,
    channelId: row.data.channel_id,
    contactId: row.data.contact_id,
    dealId: row.data.deal_id,
    chatType: row.data.chat_type,
    transport: row.data.channel.transport,
    deal,
  };
}

async function companyThreadAccess(user: SessionUser, threadId: string, action: "view" | "send"): Promise<ThreadAuthz> {
  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId: await getRequestId() });
  const { data, error } = await admin
    .from("chat_threads")
    .select("id, channel_id, contact_id, deal_id, chat_type, channel:chat_channels(transport)")
    .eq("id", threadId)
    .maybeSingle();
  if (error) throw mapDbError(error);
  const row = threadRow.safeParse(data);
  if (!row.success) throw notFound();
  let deal: DealAuthz | null = null;
  if (row.data.deal_id) {
    const d = await admin.from("deals").select("id, number, owner_id, status, archived_at, version, shared").eq("id", row.data.deal_id).maybeSingle();
    if (d.error) throw mapDbError(d.error);
    const f = dealFactsRow.parse(d.data);
    deal = { id: f.id, number: f.number, version: f.version, owner_id: f.owner_id, status: f.status, archived: f.archived_at !== null, has_prepayment: false, shared: false };
  }
  if (action === "send" && deal?.archived) throw forbidden();
  return {
    id: row.data.id,
    channelId: row.data.channel_id,
    contactId: row.data.contact_id,
    dealId: row.data.deal_id,
    chatType: row.data.chat_type,
    transport: row.data.channel.transport,
    deal,
  };
}

export async function assertContactAccess(user: SessionUser, contactId: string, action: ContactAction): Promise<{ id: string; version: number }> {
  if (!canContact(user, action)) throw forbidden();
  const db = await createUserClient();
  const { data, error } = await db.from("contacts").select("id, version, archived_at").eq("id", contactId).maybeSingle();
  if (error) throw mapDbError(error);
  const row = z.object({ id: z.uuid(), version: z.number().int(), archived_at: z.string().nullable() }).safeParse(data);
  if (!row.success) throw notFound();
  if (row.data.archived_at && action !== "view") throw forbidden();
  return { id: row.data.id, version: row.data.version };
}

export async function assertTaskAccess(
  user: SessionUser,
  taskId: string,
  action: TaskAction,
): Promise<{ id: string; deal_id: string | null; assignee_id: string; status: "open" | "done" | "cancelled"; version: number }> {
  const db = await createUserClient();
  const { data, error } = await db.from("tasks").select("id, deal_id, assignee_id, status, version").eq("id", taskId).maybeSingle();
  if (error) throw mapDbError(error);
  const row = z
    .object({ id: z.uuid(), deal_id: z.uuid().nullable(), assignee_id: z.uuid(), status: z.enum(["open", "done", "cancelled"]), version: z.number().int() })
    .safeParse(data);
  if (!row.success) throw notFound();
  if (!canTask(user, action, row.data)) throw forbidden();
  return row.data;
}

// ── Замеры ──

const measurementFacts = z.object({ id: z.uuid(), deal_id: z.uuid(), measurer_id: z.uuid().nullable(), status: z.enum(["pending", "scheduled", "done", "cancelled"]) });

/** Замер виден через RLS (иначе 404), затем политика решает, можно ли это действие. */
export async function assertMeasurementAccess(
  user: SessionUser,
  measurementId: string,
  action: MeasurementAction,
): Promise<{ id: string; dealId: string; status: "pending" | "scheduled" | "done" | "cancelled" }> {
  const db = await createUserClient();
  const { data, error } = await db.from("measurements").select("id, deal_id, measurer_id, status").eq("id", measurementId).maybeSingle();
  if (error) throw mapDbError(error);
  const row = measurementFacts.safeParse(data);
  if (!row.success) throw notFound();
  if (!canMeasurement(user, action, row.data)) throw forbidden();
  return { id: row.data.id, dealId: row.data.deal_id, status: row.data.status };
}
