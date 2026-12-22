"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canDeal, seesMoney } from "@/lib/domain/policy";
import {
  addDoorWishSchema,
  addExtraOrderSchema,
  addNoteSchema,
  archiveDealSchema,
  bulkAddTaskSchema,
  bulkMoveStageSchema,
  bulkReassignSchema,
  createDealSchema,
  dealFileNoteSchema,
  deleteDealFileSchema,
  deleteDoorWishSchema,
  deleteExtraOrderSchema,
  editNoteSchema,
  moveStageSchema,
  reassignDealSchema,
  recordPaymentSchema,
  reversePaymentSchema,
  takeDealSchema,
  updateDealCardSchema,
  updateDealSchema,
  updateDoorWishSchema,
  updateExtraOrderSchema,
} from "@/lib/validation/deals";
import { bizWallTimeToUtc } from "@/lib/domain/dates";
import { defineAction } from "@/lib/server/action";
import { auditEvent } from "@/lib/server/audit";
import { assertContactAccess, assertDealAccess } from "@/lib/server/authz";
import { AppError, conflict, forbidden, mapDbError, notFound } from "@/lib/server/errors";
import { listActiveStaff } from "@/lib/server/dal/stages";
import { cleanNote } from "@/lib/server/deal-files";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { createUserClient } from "@/lib/server/supabase/user";

const STAFF = ["admin", "manager"] as const;

function revalidateDeal(number: number) {
  revalidatePath("/deals");
  revalidatePath(`/deals/${number}`);
  revalidatePath("/");
}

async function assertActiveStaff(profileId: string, roles: readonly ("admin" | "manager" | "measurer")[]) {
  const staff = await listActiveStaff();
  const member = staff.find((s) => s.id === profileId);
  if (!member || !roles.includes(member.role)) throw new AppError("invalid", "Выберите активного сотрудника.");
}

export const createDealAction = defineAction({
  name: "deals.create",
  schema: createDealSchema,
  roles: STAFF,
  rateLimit: { scope: "deal_create", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    // менеджер создаёт сделку только на себя; руководитель — на любого или без ответственного (тогда её раздаст круг)
    const ownerId = user.role === "admin" ? (input.ownerId === undefined ? user.id : input.ownerId) : user.id;
    // цех цены не видит и не вписывает
    if (input.amount && !seesMoney(user)) throw new AppError("forbidden", "Сумму сделки вписывает менеджер продаж.");
    if (ownerId) await assertActiveStaff(ownerId, ["admin", "manager"]);
    // к существующему клиенту — только к тому, кого сотрудник видит (по номеру клиента находит база)
    if (input.contactId) await assertContactAccess(user, input.contactId, "view");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_create_deal", {
      p_actor: user.id,
      p_contact_id: input.contactId ?? null,
      // RPC ждёт все параметры: отсутствующие передаём явным null
      p_contact_name: input.contactName ?? null,
      p_contact_phone: input.contactPhone ?? null,
      p_title: input.title ?? null,
      p_amount: input.amount ?? null,
      p_city: input.city ?? null,
      p_address: input.address ?? null,
      p_owner_id: ownerId,
      p_source: input.source,
      p_stage_code: input.stageCode,
    });
    if (error) throw mapDbError(error);
    const row = z.array(z.object({ deal_id: z.uuid(), deal_number: z.number() })).min(1).parse(data)[0]!;
    revalidateDeal(row.deal_number);
    return { number: row.deal_number };
  },
});

export const updateDealAction = defineAction({
  name: "deals.update",
  schema: updateDealSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "edit");
    // явный список полей: ничего сверх него в базу не уйдёт
    const patch: Record<string, unknown> = {};
    if (input.title !== undefined) patch.title = input.title ?? "";
    if ((input.amount !== undefined || input.prepaymentPercent !== undefined) && !canDeal(user, "edit_money", deal)) {
      throw new AppError("forbidden", "Сумму сделки меняет менеджер продаж или руководитель.");
    }
    if (input.amount !== undefined) {
      if (deal.has_prepayment && !canDeal(user, "edit_amount_after_prepayment", deal)) {
        throw new AppError("forbidden", "Сумму после предоплаты меняет только руководитель.");
      }
      patch.amount = input.amount;
    }
    if (input.prepaymentPercent !== undefined) {
      if (deal.has_prepayment && !canDeal(user, "edit_amount_after_prepayment", deal)) {
        throw new AppError("forbidden", "Процент предоплаты после оплаты меняет только руководитель.");
      }
      patch.prepayment_percent = input.prepaymentPercent;
    }
    if (input.city !== undefined) patch.city = input.city;
    if (input.address !== undefined) patch.address = input.address;
    if (input.doorsCount !== undefined) patch.doors_count = input.doorsCount;
    if (input.productionTermDays !== undefined) patch.production_term_days = input.productionTermDays;
    if (input.installationRequired !== undefined) patch.installation_required = input.installationRequired;
    if (input.productionDueOn !== undefined) patch.production_due_on = input.productionDueOn;
    if (input.comment !== undefined) patch.comment = input.comment;
    if (input.orderSummary !== undefined) patch.order_summary = input.orderSummary;
    if (input.offerAmount !== undefined) {
      if (!canDeal(user, "edit_money", deal)) throw new AppError("forbidden", "Сумму КП меняет менеджер продаж или руководитель.");
      patch.offer_amount = input.offerAmount;
    }
    if (Object.keys(patch).length === 0) return { version: deal.version };

    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.from("deals").update(patch).eq("id", deal.id).eq("version", input.version).select("version").maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidateDeal(deal.number);
    return { version: (data as { version: number }).version };
  },
});

/** Имя клиента, название сделки и номер договора — из шапки карточки. */
export const updateDealCardAction = defineAction({
  name: "deals.updateCard",
  schema: updateDealCardSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "edit_card");
    const db = await createUserClient();
    const { data: cur, error: curErr } = await db.from("deals").select("contact_id, contact:contacts(full_name)").eq("id", deal.id).single();
    if (curErr) throw mapDbError(curErr);
    const row = z.object({ contact_id: z.uuid(), contact: z.object({ full_name: z.string() }) }).parse(cur);

    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("deals")
      .update({ title: input.title, contract_number: input.contractNumber ?? null })
      .eq("id", deal.id)
      .eq("version", input.version)
      .select("version")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    if (input.contactName !== row.contact.full_name) {
      const { error: cErr } = await admin.from("contacts").update({ full_name: input.contactName }).eq("id", row.contact_id);
      if (cErr) throw mapDbError(cErr);
      revalidatePath(`/contacts/${row.contact_id}`);
    }
    revalidateDeal(deal.number);
    return { version: (data as { version: number }).version };
  },
});

const dealFileRow = z.object({ id: z.uuid(), deal_id: z.uuid(), uploaded_by: z.uuid(), version: z.number().int() });

/** Файл сделки, который пользователь видит (RLS), и право его менять: автор или руководитель. */
async function loadOwnDealFile(user: { id: string; role: string }, fileId: string) {
  const db = await createUserClient();
  const { data, error } = await db.from("deal_files").select("id, deal_id, uploaded_by, version").eq("id", fileId).maybeSingle();
  if (error) throw mapDbError(error);
  const file = dealFileRow.safeParse(data);
  if (!file.success) throw notFound();
  if (file.data.uploaded_by !== user.id && user.role !== "admin") {
    throw new AppError("forbidden", "Менять и удалять файл может тот, кто его добавил, или руководитель.");
  }
  return file.data;
}

export const updateDealFileNoteAction = defineAction({
  name: "deals.fileNote",
  schema: dealFileNoteSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const file = await loadOwnDealFile(user, input.fileId);
    const deal = await assertDealAccess(user, file.deal_id, "upload");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("deal_files")
      .update({ note: cleanNote(input.note) })
      .eq("id", file.id)
      .eq("version", input.version)
      .is("deleted_at", null)
      .select("version")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidateDeal(deal.number);
    return { version: (data as { version: number }).version };
  },
});

// ── Доп. заказы: лестница, мебель, перегородка к дверям. Добавить может сотрудник со сделкой; менять и убирать —
// тот, кто добавил, или руководитель (как файлы). Сумма сделки от них не меняется.

const extraOrderRow = z.object({ id: z.uuid(), deal_id: z.uuid(), created_by: z.uuid() });

async function loadOwnExtraOrder(user: { id: string; role: string }, orderId: string) {
  const db = await createUserClient();
  const { data, error } = await db.from("deal_extra_orders").select("id, deal_id, created_by").eq("id", orderId).maybeSingle();
  if (error) throw mapDbError(error);
  const order = extraOrderRow.safeParse(data);
  if (!order.success) throw notFound();
  if (order.data.created_by !== user.id && user.role !== "admin") {
    throw new AppError("forbidden", "Менять и удалять доп. заказ может тот, кто его добавил, или руководитель.");
  }
  return order.data;
}

export const addExtraOrderAction = defineAction({
  name: "deals.extraAdd",
  schema: addExtraOrderSchema,
  roles: STAFF,
  rateLimit: { scope: "deal_extra_add", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    // доп. заказы — с суммами: цеху недоступны
    const deal = await assertDealAccess(user, input.dealId, "edit_money");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("deal_extra_orders")
      .insert({ deal_id: deal.id, kind: input.kind, description: input.description, amount: input.amount ?? null, created_by: user.id })
      .select("id")
      .single();
    if (error) throw mapDbError(error);
    revalidateDeal(deal.number);
    return { id: (data as { id: string }).id };
  },
});

export const updateExtraOrderAction = defineAction({
  name: "deals.extraUpdate",
  schema: updateExtraOrderSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const order = await loadOwnExtraOrder(user, input.orderId);
    const deal = await assertDealAccess(user, order.deal_id, "edit_money");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("deal_extra_orders")
      .update({ kind: input.kind, description: input.description, amount: input.amount ?? null })
      .eq("id", order.id)
      .eq("version", input.version)
      .is("deleted_at", null)
      .select("version")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidateDeal(deal.number);
    return { version: (data as { version: number }).version };
  },
});

export const deleteExtraOrderAction = defineAction({
  name: "deals.extraDelete",
  schema: deleteExtraOrderSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const order = await loadOwnExtraOrder(user, input.orderId);
    const deal = await assertDealAccess(user, order.deal_id, "edit_money");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin
      .from("deal_extra_orders")
      .update({ deleted_at: new Date().toISOString(), deleted_by: user.id })
      .eq("id", order.id)
      .is("deleted_at", null);
    if (error) throw mapDbError(error);
    revalidateDeal(deal.number);
    return { id: order.id };
  },
});

// ── Пожелания клиента по дверям: менеджер записывает со слов клиента. Менять и убирать может любой, кто ведёт
// сделку (ответственный, руководитель), — пожелания относятся к сделке, а не к тому, кто их записал.

const doorWishRow = z.object({ id: z.uuid(), deal_id: z.uuid() });

async function loadDoorWish(wishId: string) {
  const db = await createUserClient();
  const { data, error } = await db.from("deal_door_wishes").select("id, deal_id").eq("id", wishId).maybeSingle();
  if (error) throw mapDbError(error);
  const wish = doorWishRow.safeParse(data);
  if (!wish.success) throw notFound();
  return wish.data;
}

export const addDoorWishAction = defineAction({
  name: "deals.wishAdd",
  schema: addDoorWishSchema,
  roles: STAFF,
  rateLimit: { scope: "deal_wish_add", max: 120, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "edit_card");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("deal_door_wishes")
      .insert({ deal_id: deal.id, qty: input.qty, spec: input.door, created_by: user.id })
      .select("id")
      .single();
    if (error) throw mapDbError(error);
    revalidateDeal(deal.number);
    return { id: (data as { id: string }).id };
  },
});

export const updateDoorWishAction = defineAction({
  name: "deals.wishUpdate",
  schema: updateDoorWishSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const wish = await loadDoorWish(input.wishId);
    const deal = await assertDealAccess(user, wish.deal_id, "edit_card");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("deal_door_wishes")
      .update({ qty: input.qty, spec: input.door })
      .eq("id", wish.id)
      .eq("version", input.version)
      .is("deleted_at", null)
      .select("version")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidateDeal(deal.number);
    return { version: (data as { version: number }).version };
  },
});

export const deleteDoorWishAction = defineAction({
  name: "deals.wishDelete",
  schema: deleteDoorWishSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const wish = await loadDoorWish(input.wishId);
    const deal = await assertDealAccess(user, wish.deal_id, "edit_card");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin
      .from("deal_door_wishes")
      .update({ deleted_at: new Date().toISOString(), deleted_by: user.id })
      .eq("id", wish.id)
      .is("deleted_at", null);
    if (error) throw mapDbError(error);
    revalidateDeal(deal.number);
    return { id: wish.id };
  },
});

export const deleteDealFileAction = defineAction({
  name: "deals.fileDelete",
  schema: deleteDealFileSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const file = await loadOwnDealFile(user, input.fileId);
    const deal = await assertDealAccess(user, file.deal_id, "upload");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    // мягкое удаление: файл пропадает из карточки, в журнале видно, кто и когда его убрал
    const { error } = await admin
      .from("deal_files")
      .update({ deleted_at: new Date().toISOString(), deleted_by: user.id })
      .eq("id", file.id)
      .is("deleted_at", null);
    if (error) throw mapDbError(error);
    revalidateDeal(deal.number);
    return { id: file.id };
  },
});

export const moveDealStageAction = defineAction({
  name: "deals.moveStage",
  schema: moveStageSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const db = await createUserClient();
    const { data: target, error: tErr } = await db
      .from("pipeline_stages")
      .select("id, kind, archived_at, pipeline_id")
      .eq("id", input.toStageId)
      .maybeSingle();
    if (tErr) throw mapDbError(tErr);
    const stage = z
      .object({ id: z.uuid(), kind: z.enum(["open", "won", "lost"]), archived_at: z.string().nullable(), pipeline_id: z.uuid() })
      .safeParse(target);
    if (!stage.success || stage.data.archived_at) throw notFound();

    // повторное открытие закрытой сделки — только руководитель
    const deal = await assertDealAccess(user, input.dealId, "view");
    const action = deal.status !== "open" ? "reopen" : "move_stage";
    if (!canDeal(user, action, deal)) throw forbidden();
    if (deal.status !== "open" && stage.data.kind !== "open") {
      throw new AppError("guard", "Закрытую сделку сначала откройте — перенесите в рабочий этап.");
    }
    if (stage.data.kind === "lost" && !input.lostReasonId) {
      throw new AppError("guard", "Укажите причину отказа.");
    }

    // этап может быть в другой воронке (сделка уходит из «Продаж» в «Цех») — воронка меняется вместе с этапом
    const patch: Record<string, unknown> = { stage_id: stage.data.id, pipeline_id: stage.data.pipeline_id };
    if (stage.data.kind === "lost") {
      patch.lost_reason_id = input.lostReasonId;
      patch.lost_comment = input.lostComment;
    }
    // сумма КП из окна переноса в «Коммерческое отправлено» — деньги: цеху и чужим сделкам недоступно
    if (input.offerAmount !== undefined) {
      if (!canDeal(user, "edit_money", deal)) throw forbidden();
      patch.offer_amount = input.offerAmount;
    }
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.from("deals").update(patch).eq("id", deal.id).eq("version", input.version).select("version").maybeSingle();
    if (error) throw mapDbError(error); // guard:* → понятный текст (например, «Сначала внесите предоплату»)
    if (!data) throw conflict();
    revalidateDeal(deal.number);
    return { version: (data as { version: number }).version };
  },
});

export const takeDealAction = defineAction({
  name: "deals.take",
  schema: takeDealSchema,
  roles: STAFF,
  rateLimit: { scope: "deal_take", max: 120, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "take");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    // атомарно в базе: только открытая без ответственного или общая — иначе её уже взял другой
    const { data, error } = await admin.rpc("svc_take_deal", { p_actor: user.id, p_deal_id: deal.id });
    if (error) throw mapDbError(error); // already_taken → «Сделку уже взял другой менеджер»
    revalidateDeal(deal.number);
    return { version: z.number().int().parse(data) };
  },
});

export const reassignDealAction = defineAction({
  name: "deals.reassign",
  schema: reassignDealSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "reassign");
    if (input.ownerId) await assertActiveStaff(input.ownerId, ["admin", "manager"]);
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    // назначил руководитель — сделка больше не общая
    const { data, error } = await admin
      .from("deals")
      .update({ owner_id: input.ownerId, shared: false })
      .eq("id", deal.id)
      .eq("version", input.version)
      .select("version")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidateDeal(deal.number);
    return { version: (data as { version: number }).version };
  },
});

export const archiveDealAction = defineAction({
  name: "deals.archive",
  schema: archiveDealSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "archive");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("deals")
      .update({ archived_at: new Date().toISOString(), archived_by: user.id })
      .eq("id", deal.id)
      .eq("version", input.version)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidateDeal(deal.number);
    return { ok: true };
  },
});

// ── Массовые действия руководителя («Выбрать» в «Сделках») ──

/** Сделка, которую не удалось изменить, и почему (показываем руководителю списком). */
export type BulkFailure = { number: number; message: string };

const bulkDealRow = z.object({
  id: z.uuid(),
  number: z.number(),
  status: z.enum(["open", "won", "lost"]),
  stage_id: z.uuid(),
  owner_id: z.uuid().nullable(),
  archived_at: z.string().nullable(),
});

async function loadBulkDeals(admin: ReturnType<typeof createAdminClient>, ids: readonly string[]) {
  const { data, error } = await admin.from("deals").select("id, number, status, stage_id, owner_id, archived_at").in("id", [...new Set(ids)]);
  if (error) throw mapDbError(error);
  return z.array(bulkDealRow).parse(data ?? []).sort((a, b) => a.number - b.number);
}

/** По 10 сделок одновременно: быстро и без нагрузки на базу. */
async function inChunks<T>(items: readonly T[], fn: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += 10) await Promise.all(items.slice(i, i + 10).map(fn));
}

function revalidateBulk() {
  revalidatePath("/deals");
  revalidatePath("/tasks");
  revalidatePath("/");
}

/** Сменить ответственного у выбранных сделок. Открытые задачи прежнего ответственного переходят к новому. */
export const bulkReassignAction = defineAction({
  name: "deals.bulkReassign",
  schema: bulkReassignSchema,
  roles: ["admin"],
  rateLimit: { scope: "deal_bulk", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    await assertActiveStaff(input.ownerId, ["admin", "manager"]);
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_transfer_deals", { p_actor: user.id, p_deals: input.dealIds, p_from: null, p_to: input.ownerId });
    if (error) throw mapDbError(error);
    const count = z.number().int().parse(data);
    await auditEvent({ action: "deals.bulk_reassigned", actorId: user.id, table: "profiles", recordId: input.ownerId, requestId, meta: { selected: input.dealIds.length, moved: count } });
    revalidateBulk();
    return { count, skipped: input.dealIds.length - count };
  },
});

/** Перенести выбранные сделки на этап (в том числе в «Отказ» с причиной). Проверки этапов — те же, что при переносе одной. */
export const bulkMoveStageAction = defineAction({
  name: "deals.bulkMoveStage",
  schema: bulkMoveStageSchema,
  roles: ["admin"],
  rateLimit: { scope: "deal_bulk", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const db = await createUserClient();
    const { data: target, error: tErr } = await db.from("pipeline_stages").select("id, kind, archived_at, pipeline_id").eq("id", input.toStageId).maybeSingle();
    if (tErr) throw mapDbError(tErr);
    const stage = z
      .object({ id: z.uuid(), kind: z.enum(["open", "won", "lost"]), archived_at: z.string().nullable(), pipeline_id: z.uuid() })
      .safeParse(target);
    if (!stage.success || stage.data.archived_at) throw notFound();
    if (stage.data.kind === "lost" && !input.lostReasonId) throw new AppError("guard", "Укажите причину отказа.");

    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const deals = await loadBulkDeals(admin, input.dealIds);
    const patch: Record<string, unknown> = { stage_id: stage.data.id, pipeline_id: stage.data.pipeline_id };
    if (stage.data.kind === "lost") {
      patch.lost_reason_id = input.lostReasonId;
      patch.lost_comment = input.lostComment;
    }
    const failed: BulkFailure[] = [];
    let moved = 0;
    let skipped = input.dealIds.length - deals.length;
    await inChunks(deals, async (d) => {
      if (d.archived_at) return void failed.push({ number: d.number, message: "Сделка в архиве." });
      if (d.stage_id === stage.data.id) return void skipped++;
      if (d.status !== "open" && stage.data.kind !== "open") {
        return void failed.push({ number: d.number, message: "Закрытую сделку сначала откройте — перенесите в рабочий этап." });
      }
      const { error } = await admin.from("deals").update(patch).eq("id", d.id);
      if (error) return void failed.push({ number: d.number, message: mapDbError(error).message });
      moved++;
    });
    failed.sort((a, b) => a.number - b.number);
    await auditEvent({ action: "deals.bulk_moved", actorId: user.id, table: "pipeline_stages", recordId: stage.data.id, requestId, meta: { selected: input.dealIds.length, moved, failed: failed.length } });
    revalidateBulk();
    return { moved, skipped, failed };
  },
});

/** Поставить задачу по каждой выбранной сделке: ответственному сделки или одному сотруднику. */
export const bulkAddTaskAction = defineAction({
  name: "deals.bulkAddTask",
  schema: bulkAddTaskSchema,
  roles: ["admin"],
  rateLimit: { scope: "deal_bulk", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const staff = await listActiveStaff();
    const active = new Set(staff.filter((s) => s.role !== "measurer").map((s) => s.id));
    if (input.assigneeId && !active.has(input.assigneeId)) throw new AppError("invalid", "Выберите активного сотрудника.");
    const dueAt = bizWallTimeToUtc(input.dueDate, input.dueTime).toISOString();
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const deals = await loadBulkDeals(admin, input.dealIds);
    const failed: BulkFailure[] = [];
    const rows: Record<string, unknown>[] = [];
    for (const d of deals) {
      const assignee = input.assigneeId ?? d.owner_id;
      if (d.archived_at) failed.push({ number: d.number, message: "Сделка в архиве." });
      else if (!assignee) failed.push({ number: d.number, message: "У сделки нет ответственного." });
      else if (!active.has(assignee)) failed.push({ number: d.number, message: "Ответственный отключён — сначала передайте сделку." });
      else rows.push({ deal_id: d.id, assignee_id: assignee, kind: input.kind, title: input.title, due_at: dueAt, created_by: user.id });
    }
    if (rows.length) {
      const { error } = await admin.from("tasks").insert(rows);
      if (error) throw mapDbError(error);
    }
    await auditEvent({ action: "deals.bulk_tasks", actorId: user.id, table: "tasks", requestId, meta: { selected: input.dealIds.length, created: rows.length, failed: failed.length } });
    revalidateBulk();
    return { created: rows.length, failed };
  },
});

// ── Заметки ──

export const addNoteAction = defineAction({
  name: "notes.add",
  schema: addNoteSchema,
  roles: STAFF,
  rateLimit: { scope: "note_add", max: 120, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "add_note");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.from("notes").insert({ deal_id: deal.id, kind: "note", body: input.body, author_id: user.id });
    if (error) throw mapDbError(error);
    revalidateDeal(deal.number);
    return { ok: true };
  },
});

export const editNoteAction = defineAction({
  name: "notes.edit",
  schema: editNoteSchema,
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const db = await createUserClient();
    const { data, error } = await db.from("notes").select("id, deal_id, kind, author_id, created_at").eq("id", input.noteId).maybeSingle();
    if (error) throw mapDbError(error);
    const note = z
      .object({ id: z.uuid(), deal_id: z.uuid().nullable(), kind: z.string(), author_id: z.uuid().nullable(), created_at: z.string() })
      .safeParse(data);
    if (!note.success || !note.data.deal_id) throw notFound();
    // править можно свою обычную заметку в течение суток (руководитель — любую обычную)
    const ageMs = Date.now() - Date.parse(note.data.created_at);
    const own = note.data.author_id === user.id && ageMs < 86_400_000;
    if (note.data.kind !== "note" || (!own && user.role !== "admin")) throw forbidden();
    const deal = await assertDealAccess(user, note.data.deal_id, "add_note");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error: uErr } = await admin.from("notes").update({ body: input.body }).eq("id", note.data.id);
    if (uErr) throw mapDbError(uErr);
    revalidateDeal(deal.number);
    return { ok: true };
  },
});

// ── Платежи ──

export const recordPaymentAction = defineAction({
  name: "payments.record",
  schema: recordPaymentSchema,
  roles: STAFF,
  rateLimit: { scope: "payment_record", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "record_payment");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_record_payment", {
      p_actor: user.id,
      p_deal_id: deal.id,
      p_kind: input.kind,
      p_amount: input.amount,
      p_method: input.method,
      p_paid_on: input.paidOn,
      p_comment: input.comment ?? null,
      p_idempotency_key: input.idempotencyKey,
    });
    if (error) throw mapDbError(error);
    const row = z.array(z.object({ payment_id: z.uuid(), measurement_id: z.uuid().nullable(), created: z.boolean() })).min(1).parse(data)[0]!;
    revalidateDeal(deal.number);
    // id оплаты — чтобы сразу прикрепить к ней чек
    return { measurementCreated: row.measurement_id !== null, paymentId: row.payment_id };
  },
});

export const reversePaymentAction = defineAction({
  name: "payments.reverse",
  schema: reversePaymentSchema,
  // руководитель или сотрудник с галочкой «Может сторнировать оплаты» — проверяет canDeal(reverse_payment)
  roles: STAFF,
  handler: async (input, { user, requestId }) => {
    const db = await createUserClient();
    const { data, error } = await db.from("deal_payments").select("id, deal_id, kind").eq("id", input.paymentId).maybeSingle();
    if (error) throw mapDbError(error);
    const payment = z.object({ id: z.uuid(), deal_id: z.uuid(), kind: z.string() }).safeParse(data);
    if (!payment.success) throw notFound();
    if (payment.data.kind === "reversal") throw new AppError("guard", "Сторно не сторнируется.");
    const deal = await assertDealAccess(user, payment.data.deal_id, "reverse_payment");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error: rErr } = await admin.rpc("svc_reverse_payment", {
      p_actor: user.id,
      p_payment_id: payment.data.id,
      p_reason: input.reason,
      p_idempotency_key: input.idempotencyKey,
    });
    if (rErr) {
      if (rErr.code === "23505") throw new AppError("conflict", "Этот платёж уже сторнирован.");
      throw mapDbError(rErr);
    }
    revalidateDeal(deal.number);
    return { ok: true };
  },
});
