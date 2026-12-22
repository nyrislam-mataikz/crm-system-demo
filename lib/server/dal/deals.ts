import "server-only";
import { cache } from "react";
import { z } from "zod";
import { addDays, bizToday, bizWallTimeToUtc } from "@/lib/domain/dates";
import { parseDealNumber } from "@/lib/domain/deal-number";
import { orderDoorsSchema, type OrderDoors } from "@/lib/domain/order-summary";
import { phoneDigits } from "@/lib/domain/phone";
import { seesMoney } from "@/lib/domain/policy";
import { effectiveTaskFilter, TASK_FILTERS, taskFilterConditions, type ColumnTaskFilter, type TaskFilter } from "@/lib/domain/task-filter";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { mapDbError, notFound } from "../errors";
import { createUserClient } from "../supabase/user";
import { CALL_SELECT, parseCalls, type CallDTO } from "./calls";
import { sharedPoolOpen } from "./shared-pool";
import { listStages, type StageDTO } from "./stages";

// Деньги читаем строкой (numeric::text), чтобы не потерять точность в JSON.

const money = z.string().nullable();
const SAFE_QUERY = /[^\p{L}\p{N}\s+\-]/gu;

/** Поисковая строка без символов, значимых для фильтров PostgREST и LIKE. */
export function sanitizeQuery(q: string | undefined | null): string {
  return (q ?? "").replace(SAFE_QUERY, " ").replace(/\s+/g, " ").trim().slice(0, 64);
}

/** Шаблон ILIKE для PostgREST: слова по порядку («Айгерим К» → *Айгерим*К*). */
function likePattern(q: string): string {
  return `*${q.replace(/\s+/g, "*")}*`;
}

export type MeasurementBrief = { id: string; status: "pending" | "scheduled"; dueOn: string | null; start: string | null } | null;

export type BoardCardDTO = {
  id: string;
  number: number;
  title: string;
  contactName: string;
  contactPhone: string | null;
  ownerId: string | null;
  ownerName: string | null;
  amount: string | null;
  netPaid: string;
  requiredPrepayment: string | null;
  stageId: string;
  status: "open" | "won" | "lost";
  stageChangedAt: string;
  /** когда поступила заявка (создана сделка) — «6 минут назад» на карточке */
  createdAt: string;
  /** оплат без прикреплённого чека — метка «Нет чека» */
  receiptsMissing: number;
  source: string;
  measurement: MeasurementBrief;
  contractNumber: string | null;
  /** ближайший срок открытой задачи и сколько их всего — метка задач на карточке */
  nextTaskAt: string | null;
  openTasks: number;
  version: number;
  /** общая (идёт раздача): видна всем менеджерам, пока её не возьмут */
  shared: boolean;
  /** сумма коммерческого предложения (цеху — null) */
  offerAmount: string | null;
  /** что заказал клиент — вписал менеджер */
  orderSummary: string | null;
  /** сводка дверей по бланку замера или пожеланиям — только у сделок цеха */
  orderDoors: OrderDoors | null;
};

/** total — сколько всего сделок в колонке (null — при поиске не считаем); на доске — первые BOARD_PER_STAGE. */
export type BoardColumnDTO = { stage: StageDTO; cards: BoardCardDTO[]; truncated: boolean; total: number | null };
/** shared — общие (были до раздачи 06.11, видны всем менеджерам, пока их не возьмут) */
export type OwnerFilter = "all" | "mine" | "unassigned" | "shared";

const boardRow = z.object({
  id: z.uuid(),
  number: z.number(),
  title: z.string(),
  stage_id: z.uuid(),
  status: z.enum(["open", "won", "lost"]),
  owner_id: z.uuid().nullable(),
  owner_name: z.string().nullable(),
  amount: money,
  net_paid: money,
  required_prepayment: money,
  contact_name: z.string(),
  contact_phone: z.string().nullable(),
  stage_changed_at: z.string(),
  created_at: z.string(),
  source_channel: z.string(),
  measurement_id: z.uuid().nullable(),
  measurement_status: z.enum(["pending", "scheduled"]).nullable(),
  measurement_due_on: z.string().nullable(),
  measurement_start: z.string().nullable(),
  contract_number: z.string().nullable(),
  next_task_at: z.string().nullable(),
  open_tasks: z.number().int(),
  version: z.number().int(),
  shared: z.boolean(),
  receipts_missing: z.number().int(),
  offer_amount: money,
  order_summary: z.string().nullable(),
  // сводка считается в базе; кривую (чего быть не должно) просто не показываем, доска из-за неё не падает
  order_doors: z.unknown().transform((v) => {
    const r = orderDoorsSchema.safeParse(v);
    return r.success ? r.data : null;
  }),
});

const BOARD_SELECT =
  "id, number, title, stage_id, status, owner_id, owner_name, amount::text, net_paid::text, required_prepayment::text, " +
  "contact_name, contact_phone, stage_changed_at, created_at, source_channel, measurement_id, measurement_status, measurement_due_on, measurement_start, contract_number, next_task_at, open_tasks, version, shared, receipts_missing, " +
  "offer_amount::text, order_summary, order_doors";

/** money=false — цех: суммы и оплаты сервер не отдаёт вовсе (не только не показывает). */
function toCard(r: z.infer<typeof boardRow>, money: boolean): BoardCardDTO {
  if (!money) return toCard({ ...r, amount: null, net_paid: null, required_prepayment: null, receipts_missing: 0, offer_amount: null }, true);
  return {
    id: r.id,
    number: r.number,
    title: r.title,
    contactName: r.contact_name,
    contactPhone: r.contact_phone,
    ownerId: r.owner_id,
    ownerName: r.owner_name,
    amount: r.amount,
    netPaid: r.net_paid ?? "0.00",
    requiredPrepayment: r.required_prepayment,
    stageId: r.stage_id,
    status: r.status,
    stageChangedAt: r.stage_changed_at,
    createdAt: r.created_at,
    receiptsMissing: r.receipts_missing,
    source: r.source_channel,
    measurement:
      r.measurement_id && r.measurement_status
        ? { id: r.measurement_id, status: r.measurement_status, dueOn: r.measurement_due_on, start: r.measurement_start }
        : null,
    contractNumber: r.contract_number,
    nextTaskAt: r.next_task_at,
    openTasks: r.open_tasks,
    version: r.version,
    shared: r.shared,
    offerAmount: r.offer_amount,
    orderSummary: r.order_summary,
    orderDoors: r.order_doors,
  };
}

/**
 * Отбор руководителя (18.11): конкретный ответственный и дата поступления заявки — [from, to) по Алматы.
 * Менеджер видит только свои сделки (RLS), поэтому ему этот отбор не нужен — страница передаёт его только руководителю.
 */
export type DealExtraFilter = { employeeId?: string | null; from?: string | null; to?: string | null };

type FilterChain = { eq(c: string, v: unknown): FilterChain; gte(c: string, v: unknown): FilterChain; lt(c: string, v: unknown): FilterChain };

function applyExtra<Q>(query: Q, f: DealExtraFilter | undefined): Q {
  if (!f) return query;
  let q = query as unknown as FilterChain;
  if (f.employeeId) q = q.eq("owner_id", f.employeeId);
  if (f.from) q = q.gte("created_at", f.from);
  if (f.to) q = q.lt("created_at", f.to);
  return q as unknown as Q;
}

/** Карточек в колонке доски: остальные — «Ещё N» (списком). Рисовать сотни карточек разом тяжело для браузера. */
export const BOARD_PER_STAGE = 30;

/** Отбор по задачам действует только в колонках «в работе»: у закрытых сделок метки задач нет. */
function stageTaskFilter(stage: StageDTO, task: TaskFilter | undefined): TaskFilter | undefined {
  return stage.kind === "open" ? task : undefined;
}

/** Карточки одной колонки доски — тот же отбор и порядок, что на доске (для «Показать ещё»). */
function boardStageQuery(
  db: Awaited<ReturnType<typeof createUserClient>>,
  user: SessionUser,
  stage: StageDTO,
  filters: { owner: OwnerFilter; q: string | null; task?: TaskFilter; now: Date; extra?: DealExtraFilter },
) {
  const since = new Date(filters.now.getTime() - 30 * 86_400_000).toISOString();
  let query = applyExtra(db.from("deal_board_items").select(BOARD_SELECT).is("archived_at", null).eq("stage_id", stage.id), filters.extra);
  if (filters.owner === "mine") query = query.eq("owner_id", user.id);
  if (filters.owner === "unassigned") query = query.is("owner_id", null);
  if (filters.owner === "shared") query = query.eq("shared", true);
  const task = stageTaskFilter(stage, filters.task);
  if (task) for (const [column, op, value] of taskFilterConditions(task, filters.now)) query = query.filter(column, op, value);
  const q = filters.q;
  if (q) {
    const num = parseDealNumber(q);
    const digits = phoneDigits(q);
    const parts = [`contact_name.ilike.${likePattern(q)}`, `title.ilike.${likePattern(q)}`, `contract_number.ilike.${likePattern(q)}`];
    if (digits.length >= 4) parts.push(`contact_phone.ilike.*${digits}*`);
    if (num !== null) parts.push(`number.eq.${num}`);
    query = query.or(parts.join(","));
  }
  // при равных датах порядок по номеру — иначе страницы «Показать ещё» могли бы пересекаться
  return stage.kind === "open"
    ? query.order("stage_changed_at", { ascending: false }).order("number", { ascending: false })
    : query.gte("closed_at", since).order("closed_at", { ascending: false }).order("number", { ascending: false });
}

/** «Показать ещё» в колонке доски: следующие BOARD_PER_STAGE карточек этапа после offset (task — отбор, действующий в колонке). */
export async function getBoardStageCards(
  user: SessionUser,
  filters: { stageId: string; owner: OwnerFilter; q?: string; task?: TaskFilter; offset: number; extra?: DealExtraFilter },
): Promise<{ cards: BoardCardDTO[]; hasMore: boolean }> {
  assertStaff(user);
  const stage = (await listStages({ includeArchived: true, all: true })).find((s) => s.id === filters.stageId);
  if (!stage) throw notFound();
  const db = await createUserClient();
  const from = Math.max(0, filters.offset);
  const { data, error } = await boardStageQuery(db, user, stage, { owner: filters.owner, q: sanitizeQuery(filters.q), task: filters.task, now: new Date(), extra: filters.extra }).range(
    from,
    from + BOARD_PER_STAGE,
  );
  if (error) throw mapDbError(error);
  const rows = (data ?? []).map((row) => toCard(boardRow.parse(row), seesMoney(user)));
  return { cards: rows.slice(0, BOARD_PER_STAGE), hasMore: rows.length > BOARD_PER_STAGE };
}

/**
 * Доска воронки: по каждому этапу — последние по смене этапа (открытые) или закрытые за 30 дней.
 * task — общий отбор по задачам, columns — свой отбор у отдельных колонок (важнее общего).
 */
export async function getBoard(
  user: SessionUser,
  filters: {
    owner: OwnerFilter;
    q?: string;
    pipelineId: string;
    task?: TaskFilter;
    columns?: Readonly<Record<string, ColumnTaskFilter>>;
    extra?: DealExtraFilter;
  },
): Promise<BoardColumnDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  const stages = await listStages({ pipelineId: filters.pipelineId });
  const q = sanitizeQuery(filters.q);
  const now = new Date();
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const taskFor = (stage: StageDTO) => stageTaskFilter(stage, effectiveTaskFilter(filters.task, filters.columns?.[stage.id]));

  const cardsFor = (stage: StageDTO) => boardStageQuery(db, user, stage, { owner: filters.owner, q, task: taskFor(stage), now, extra: filters.extra }).range(
      0,
      BOARD_PER_STAGE,
    );
  // сколько всего в колонке — по таблице сделок, без тяжёлого представления; с отбором по задачам — по представлению
  const countFor = (stage: StageDTO) => {
    const task = taskFor(stage);
    let query = db
      .from(task || filters.owner === "shared" ? "deal_board_items" : "deals")
      .select("id", { count: "exact", head: true })
      .is("archived_at", null)
      .eq("stage_id", stage.id);
    if (filters.owner === "mine") query = query.eq("owner_id", user.id);
    if (filters.owner === "unassigned") query = query.is("owner_id", null);
    if (filters.owner === "shared") query = query.eq("shared", true);
    if (stage.kind !== "open") query = query.gte("closed_at", since);
    if (task) for (const [column, op, value] of taskFilterConditions(task, now)) query = query.filter(column, op, value);
    return applyExtra(query, filters.extra);
  };

  const results = await Promise.all(stages.map((stage) => Promise.all([cardsFor(stage), q ? null : countFor(stage)])));
  return stages.map((stage, i) => {
    const [cardsRes, countRes] = results[i]!;
    if (cardsRes.error) throw mapDbError(cardsRes.error);
    if (countRes?.error) throw mapDbError(countRes.error);
    const rows = (cardsRes.data ?? []).map((row) => toCard(boardRow.parse(row), seesMoney(user)));
    return { stage, cards: rows.slice(0, BOARD_PER_STAGE), truncated: rows.length > BOARD_PER_STAGE, total: countRes?.count ?? null };
  });
}

/** Сколько открытых сделок под каждым отбором по задачам (цифры на кнопках фильтра, как сводка в amoCRM). */
export async function getTaskFilterCounts(
  user: SessionUser,
  filters: { owner: OwnerFilter; pipelineId?: string; extra?: DealExtraFilter },
): Promise<Record<TaskFilter, number>> {
  assertStaff(user);
  const db = await createUserClient();
  const now = new Date();
  const results = await Promise.all(
    TASK_FILTERS.map((f) => {
      let query = db.from("deal_board_items").select("id", { count: "exact", head: true }).is("archived_at", null).eq("status", "open");
      if (filters.pipelineId) query = query.eq("pipeline_id", filters.pipelineId);
      if (filters.owner === "mine") query = query.eq("owner_id", user.id);
      if (filters.owner === "unassigned") query = query.is("owner_id", null);
      if (filters.owner === "shared") query = query.eq("shared", true);
      for (const [column, op, value] of taskFilterConditions(f, now)) query = query.filter(column, op, value);
      return applyExtra(query, filters.extra);
    }),
  );
  const out = {} as Record<TaskFilter, number>;
  TASK_FILTERS.forEach((f, i) => {
    const r = results[i]!;
    if (r.error) throw mapDbError(r.error);
    out[f] = r.count ?? 0;
  });
  return out;
}

/** Список сделок (таблица): все статусы, с фильтрами и постранично. */
export async function listDeals(
  user: SessionUser,
  filters: {
    owner: OwnerFilter;
    q?: string;
    status?: "open" | "won" | "lost" | "all";
    page?: number;
    stageId?: string;
    task?: TaskFilter;
    extra?: DealExtraFilter;
  },
): Promise<{ items: BoardCardDTO[]; hasMore: boolean }> {
  assertStaff(user);
  const db = await createUserClient();
  const page = Math.max(0, filters.page ?? 0);
  const size = 50;
  let query = applyExtra(db.from("deal_board_items").select(BOARD_SELECT).is("archived_at", null), filters.extra);
  if (filters.status && filters.status !== "all") query = query.eq("status", filters.status);
  if (filters.stageId) query = query.eq("stage_id", filters.stageId);
  if (filters.owner === "mine") query = query.eq("owner_id", user.id);
  if (filters.owner === "unassigned") query = query.is("owner_id", null);
  if (filters.owner === "shared") query = query.eq("shared", true);
  if (filters.task) for (const [column, op, value] of taskFilterConditions(filters.task)) query = query.filter(column, op, value);
  const q = sanitizeQuery(filters.q);
  if (q) {
    const num = parseDealNumber(q);
    const digits = phoneDigits(q);
    const parts = [`contact_name.ilike.${likePattern(q)}`, `title.ilike.${likePattern(q)}`, `contract_number.ilike.${likePattern(q)}`];
    if (digits.length >= 4) parts.push(`contact_phone.ilike.*${digits}*`);
    if (num !== null) parts.push(`number.eq.${num}`);
    query = query.or(parts.join(","));
  }
  const { data, error } = await query.order("created_at", { ascending: false }).range(page * size, page * size + size);
  if (error) throw mapDbError(error);
  const rows = (data ?? []).map((r) => toCard(boardRow.parse(r), seesMoney(user)));
  return { items: rows.slice(0, size), hasMore: rows.length > size };
}

// ── Карточка сделки ──

export type DealCardDTO = {
  id: string;
  number: number;
  title: string;
  status: "open" | "won" | "lost";
  stageId: string;
  ownerId: string | null;
  ownerName: string | null;
  amount: string | null;
  prepaymentPercent: string;
  city: string | null;
  address: string | null;
  doorsCount: number | null;
  productionTermDays: number | null;
  productionDueOn: string | null;
  installationRequired: boolean | null;
  source: string;
  firstTouchAt: string | null;
  lostReason: string | null;
  lostComment: string | null;
  closedAt: string | null;
  stageChangedAt: string;
  createdAt: string;
  amoId: number | null;
  contractNumber: string | null;
  comment: string | null;
  /** сумма коммерческого предложения (цеху — null) */
  offerAmount: string | null;
  /** что заказал клиент — коротко, для доски цеха */
  orderSummary: string | null;
  archived: boolean;
  /** общая: видна всем менеджерам, пока её кто-нибудь не возьмёт (только пока идёт раздача) */
  shared: boolean;
  version: number;
  contact: {
    id: string;
    fullName: string;
    phone: string | null;
    phonesExtra: string[];
    city: string | null;
    address: string | null;
    companyName: string | null;
    note: string | null;
    messengerName: string | null;
    version: number;
  };
  financials: { netPaid: string; requiredPrepayment: string | null; remaining: string | null; hasPrepayment: boolean };
};

const cardRow = z.object({
  id: z.uuid(),
  number: z.number(),
  title: z.string(),
  status: z.enum(["open", "won", "lost"]),
  stage_id: z.uuid(),
  owner_id: z.uuid().nullable(),
  amount: money,
  prepayment_percent: z.string(),
  city: z.string().nullable(),
  address: z.string().nullable(),
  doors_count: z.number().int().nullable(),
  production_term_days: z.number().int().nullable(),
  production_due_on: z.string().nullable(),
  installation_required: z.boolean().nullable(),
  source_channel: z.string(),
  first_touch_at: z.string().nullable(),
  lost_comment: z.string().nullable(),
  closed_at: z.string().nullable(),
  stage_changed_at: z.string(),
  created_at: z.string(),
  amo_id: z.number().nullable(),
  contract_number: z.string().nullable(),
  comment: z.string().nullable(),
  offer_amount: money,
  order_summary: z.string().nullable(),
  archived_at: z.string().nullable(),
  version: z.number().int(),
  shared: z.boolean(),
  owner: z.object({ full_name: z.string() }).nullable(),
  lost_reason: z.object({ name: z.string() }).nullable(),
  contact: z.object({
    id: z.uuid(),
    full_name: z.string(),
    phone_e164: z.string().nullable(),
    phones_extra: z.array(z.string()),
    city: z.string().nullable(),
    address: z.string().nullable(),
    company_name: z.string().nullable(),
    note: z.string().nullable(),
    messenger_name: z.string().nullable(),
    version: z.number().int(),
  }),
});

export const getDealCard = cache(async (user: SessionUser, number: number): Promise<DealCardDTO> => {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db
    .from("deals")
    .select(
      "id, number, title, status, stage_id, owner_id, amount::text, prepayment_percent::text, city, address, doors_count, " +
        "production_term_days, production_due_on, installation_required, source_channel, first_touch_at, " +
        "lost_comment, closed_at, stage_changed_at, created_at, amo_id, contract_number, comment, offer_amount::text, order_summary, " +
        "archived_at, version, shared, owner:profiles!deals_owner_id_fkey(full_name), lost_reason:lost_reasons(name), " +
        "contact:contacts(id, full_name, phone_e164, phones_extra, city, address, company_name, note, messenger_name, version)",
    )
    .eq("number", number)
    .maybeSingle();
  if (error) throw mapDbError(error);
  const parsed = cardRow.safeParse(data);
  if (!parsed.success) throw notFound();
  const r = parsed.data;

  const [{ data: fin, error: finErr }, pool] = await Promise.all([
    db.from("deal_financials").select("net_paid::text, required_prepayment::text, remaining::text, has_prepayment").eq("deal_id", r.id).maybeSingle(),
    r.shared ? sharedPoolOpen() : Promise.resolve(false),
  ]);
  if (finErr) throw mapDbError(finErr);
  const f = z
    .object({ net_paid: money, required_prepayment: money, remaining: money, has_prepayment: z.boolean() })
    .parse(fin ?? { net_paid: "0.00", required_prepayment: null, remaining: null, has_prepayment: false });

  const card: DealCardDTO = {
    id: r.id,
    number: r.number,
    title: r.title,
    status: r.status,
    stageId: r.stage_id,
    ownerId: r.owner_id,
    ownerName: r.owner?.full_name ?? null,
    amount: r.amount,
    prepaymentPercent: r.prepayment_percent,
    city: r.city,
    address: r.address,
    doorsCount: r.doors_count,
    productionTermDays: r.production_term_days,
    productionDueOn: r.production_due_on,
    installationRequired: r.installation_required,
    source: r.source_channel,
    firstTouchAt: r.first_touch_at,
    lostReason: r.lost_reason?.name ?? null,
    lostComment: r.lost_comment,
    closedAt: r.closed_at,
    stageChangedAt: r.stage_changed_at,
    createdAt: r.created_at,
    amoId: r.amo_id,
    contractNumber: r.contract_number,
    comment: r.comment,
    offerAmount: r.offer_amount,
    orderSummary: r.order_summary,
    archived: r.archived_at !== null,
    shared: pool && r.status === "open" && r.archived_at === null,
    version: r.version,
    contact: {
      id: r.contact.id,
      fullName: r.contact.full_name,
      phone: r.contact.phone_e164,
      phonesExtra: r.contact.phones_extra,
      city: r.contact.city,
      address: r.contact.address,
      companyName: r.contact.company_name,
      note: r.contact.note,
      messengerName: r.contact.messenger_name,
      version: r.contact.version,
    },
    financials: { netPaid: f.net_paid ?? "0.00", requiredPrepayment: f.required_prepayment, remaining: f.remaining, hasPrepayment: f.has_prepayment },
  };
  // цех цены не видит: суммы и оплаты наружу не уходят («есть предоплата» остаётся — от неё зависят права и этапы)
  if (!seesMoney(user)) {
    card.amount = null;
    card.offerAmount = null;
    card.financials = { netPaid: "0.00", requiredPrepayment: null, remaining: null, hasPrepayment: card.financials.hasPrepayment };
  }
  return card;
});

// ── Платежи ──

export type PaymentDTO = {
  id: string;
  kind: "prepayment" | "balance" | "refund" | "reversal";
  amount: string;
  method: "cash" | "kaspi" | "card" | "bank_transfer" | "other";
  paidOn: string;
  comment: string | null;
  reversesPaymentId: string | null;
  reversed: boolean;
  createdAt: string;
  /** оплата внесена менеджером после 18.11 — к ней нужен чек */
  needsReceipt: boolean;
  /** прикреплённые чеки (файлы сделки) */
  receiptIds: string[];
};

export async function listPayments(user: SessionUser, dealId: string): Promise<PaymentDTO[]> {
  assertStaff(user);
  if (!seesMoney(user)) return [];
  const db = await createUserClient();
  const { data, error } = await db
    .from("deal_payments")
    .select("id, kind, amount::text, method, paid_on, comment, reverses_payment_id, created_at, needs_receipt")
    .eq("deal_id", dealId)
    .order("created_at", { ascending: true });
  if (error) throw mapDbError(error);
  const receipts = await db.from("deal_files").select("id, payment_id").eq("deal_id", dealId).eq("kind", "receipt").order("created_at");
  if (receipts.error) throw mapDbError(receipts.error);
  const receiptIds = new Map<string, string[]>();
  for (const f of z.array(z.object({ id: z.uuid(), payment_id: z.uuid() })).parse(receipts.data ?? [])) {
    receiptIds.set(f.payment_id, [...(receiptIds.get(f.payment_id) ?? []), f.id]);
  }
  const rows = z
    .array(
      z.object({
        id: z.uuid(),
        kind: z.enum(["prepayment", "balance", "refund", "reversal"]),
        amount: z.string(),
        method: z.enum(["cash", "kaspi", "card", "bank_transfer", "other"]),
        paid_on: z.string(),
        comment: z.string().nullable(),
        reverses_payment_id: z.uuid().nullable(),
        created_at: z.string(),
        needs_receipt: z.boolean(),
      }),
    )
    .parse(data ?? []);
  const reversed = new Set(rows.map((r) => r.reverses_payment_id).filter(Boolean));
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    amount: r.amount,
    method: r.method,
    paidOn: r.paid_on,
    comment: r.comment,
    reversesPaymentId: r.reverses_payment_id,
    reversed: reversed.has(r.id),
    createdAt: r.created_at,
    needsReceipt: r.needs_receipt,
    receiptIds: receiptIds.get(r.id) ?? [],
  }));
}

// ── Замер (последний по сделке) ──

export type DealMeasurementDTO = {
  id: string;
  status: "pending" | "scheduled" | "done" | "cancelled";
  version: number;
  dueOn: string | null;
  scheduledStart: string | null;
  durationMin: number;
  measurerId: string | null;
  measurerName: string | null;
  instructions: string | null;
  isLateScheduled: boolean;
  lateReason: string | null;
  doneAt: string | null;
  doorsCount: number | null;
  cancelReason: string | null;
} | null;

export async function getDealMeasurement(user: SessionUser, dealId: string): Promise<DealMeasurementDTO> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db
    .from("measurements")
    .select(
      "id, status, version, due_on, scheduled_start, duration_min, measurer_id, instructions, is_late_scheduled, late_reason, done_at, doors_count, " +
        "cancel_reason, measurer:profiles!measurements_measurer_id_fkey(full_name)",
    )
    .eq("deal_id", dealId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw mapDbError(error);
  if (!data) return null;
  const r = z
    .object({
      id: z.uuid(),
      status: z.enum(["pending", "scheduled", "done", "cancelled"]),
      version: z.number().int(),
      due_on: z.string().nullable(),
      scheduled_start: z.string().nullable(),
      duration_min: z.number().int(),
      measurer_id: z.uuid().nullable(),
      instructions: z.string().nullable(),
      is_late_scheduled: z.boolean(),
      late_reason: z.string().nullable(),
      done_at: z.string().nullable(),
      doors_count: z.number().int().nullable(),
      cancel_reason: z.string().nullable(),
      measurer: z.object({ full_name: z.string() }).nullable(),
    })
    .parse(data);
  return {
    id: r.id,
    status: r.status,
    version: r.version,
    dueOn: r.due_on,
    scheduledStart: r.scheduled_start,
    durationMin: r.duration_min,
    measurerId: r.measurer_id,
    measurerName: r.measurer?.full_name ?? null,
    instructions: r.instructions,
    isLateScheduled: r.is_late_scheduled,
    lateReason: r.late_reason,
    doneAt: r.done_at,
    doorsCount: r.doors_count,
    cancelReason: r.cancel_reason,
  };
}

// ── Лента сделки: заметки, этапы, события ──

export type TimelineItem =
  | { type: "note"; id: string; at: string; kind: string; body: string; author: string | null; editedAt: string | null; authorId: string | null }
  | { type: "stage"; id: string; at: string; from: string | null; to: string; who: string | null; source: string }
  | { type: "event"; id: string; at: string; kind: string; payload: Record<string, unknown>; who: string | null }
  | { type: "call"; id: string; at: string; call: CallDTO };

export const profileNames = cache(async (): Promise<Map<string, string>> => {
  const db = await createUserClient();
  const { data, error } = await db.from("profiles").select("id, full_name");
  if (error) throw mapDbError(error);
  return new Map(z.array(z.object({ id: z.uuid(), full_name: z.string() })).parse(data ?? []).map((p) => [p.id, p.full_name]));
});

const MONEY_FIELDS = new Set(["amount", "prepayment_percent", "offer_amount"]);

export async function getDealTimeline(user: SessionUser, dealId: string): Promise<TimelineItem[]> {
  assertStaff(user);
  const money = seesMoney(user);
  const db = await createUserClient();
  const [notes, history, events, calls, stages, names] = await Promise.all([
    db.from("notes").select("id, kind, body, author_id, author_name_snapshot, created_at, edited_at").eq("deal_id", dealId).is("archived_at", null).order("created_at", { ascending: false }).limit(200),
    db.from("deal_stage_history").select("id, from_stage_id, to_stage_id, changed_by, source, changed_at").eq("deal_id", dealId).order("changed_at", { ascending: false }).limit(200),
    db.from("deal_events").select("id, kind, payload, actor_id, occurred_at").eq("deal_id", dealId).neq("kind", "created").order("occurred_at", { ascending: false }).limit(200),
    db.from("calls").select(CALL_SELECT).eq("deal_id", dealId).order("started_at", { ascending: false }).limit(200),
    listStages({ includeArchived: true, all: true }),
    profileNames(),
  ]);
  for (const r of [notes, history, events, calls]) if (r.error) throw mapDbError(r.error);
  const stageName = new Map(stages.map((s) => [s.id, s.name]));

  const items: TimelineItem[] = [];
  for (const n of z
    .array(z.object({ id: z.uuid(), kind: z.string(), body: z.string(), author_id: z.uuid().nullable(), author_name_snapshot: z.string().nullable(), created_at: z.string(), edited_at: z.string().nullable() }))
    .parse(notes.data ?? [])) {
    items.push({ type: "note", id: n.id, at: n.created_at, kind: n.kind, body: n.body, author: n.author_name_snapshot, editedAt: n.edited_at, authorId: n.author_id });
  }
  for (const h of z
    .array(z.object({ id: z.number(), from_stage_id: z.uuid().nullable(), to_stage_id: z.uuid(), changed_by: z.uuid().nullable(), source: z.string(), changed_at: z.string() }))
    .parse(history.data ?? [])) {
    items.push({
      type: "stage",
      id: `h${h.id}`,
      at: h.changed_at,
      from: h.from_stage_id ? (stageName.get(h.from_stage_id) ?? "—") : null,
      to: stageName.get(h.to_stage_id) ?? "—",
      who: h.changed_by ? (names.get(h.changed_by) ?? null) : null,
      source: h.source,
    });
  }
  for (const e of z
    .array(z.object({ id: z.number(), kind: z.string(), payload: z.record(z.string(), z.unknown()), actor_id: z.uuid().nullable(), occurred_at: z.string() }))
    .parse(events.data ?? [])) {
    let payload = e.payload;
    // цех: смена суммы и процента предоплаты в ленте не видна
    if (!money && e.kind === "fields_changed") {
      payload = Object.fromEntries(Object.entries(payload).filter(([k]) => !MONEY_FIELDS.has(k)));
      if (!Object.keys(payload).length) continue;
    }
    items.push({ type: "event", id: `e${e.id}`, at: e.occurred_at, kind: e.kind, payload, who: e.actor_id ? (names.get(e.actor_id) ?? null) : null });
  }
  for (const c of parseCalls(calls.data)) items.push({ type: "call", id: `c${c.id}`, at: c.startedAt, call: c });
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

// ── Задачи ──

export type TaskDTO = {
  id: string;
  dealId: string | null;
  dealNumber: number | null;
  contactName: string | null;
  assigneeId: string;
  assigneeName: string | null;
  kind: "call" | "meeting" | "follow_up" | "other";
  title: string;
  description: string | null;
  dueAt: string;
  status: "open" | "done" | "cancelled";
  result: string | null;
  version: number;
  /** задача поставлена во внутреннем чате */
  teamChatId: string | null;
};

const taskRow = z.object({
  id: z.uuid(),
  deal_id: z.uuid().nullable(),
  assignee_id: z.uuid(),
  kind: z.enum(["call", "meeting", "follow_up", "other"]),
  title: z.string(),
  description: z.string().nullable(),
  due_at: z.string(),
  status: z.enum(["open", "done", "cancelled"]),
  result: z.string().nullable(),
  version: z.number().int(),
  deal: z.object({ number: z.number(), contact: z.object({ full_name: z.string() }).nullable() }).nullable(),
  team_task: z.object({ chat_id: z.uuid() }).nullable().optional(),
});

const TASK_SELECT =
  "id, deal_id, assignee_id, kind, title, description, due_at, status, result, version, deal:deals(number, contact:contacts(full_name)), team_task:team_tasks(chat_id)";

async function mapTasks(rows: unknown[]): Promise<TaskDTO[]> {
  const names = await profileNames();
  return z
    .array(taskRow)
    .parse(rows)
    .map((t) => ({
      id: t.id,
      dealId: t.deal_id,
      dealNumber: t.deal?.number ?? null,
      contactName: t.deal?.contact?.full_name ?? null,
      assigneeId: t.assignee_id,
      assigneeName: names.get(t.assignee_id) ?? null,
      kind: t.kind,
      title: t.title,
      description: t.description,
      dueAt: t.due_at,
      status: t.status,
      result: t.result,
      version: t.version,
      teamChatId: t.team_task?.chat_id ?? null,
    }));
}

export async function listDealTasks(user: SessionUser, dealId: string): Promise<TaskDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db.from("tasks").select(TASK_SELECT).eq("deal_id", dealId).order("status").order("due_at").limit(100);
  if (error) throw mapDbError(error);
  return mapTasks(data ?? []);
}

export async function listTasks(user: SessionUser, scope: "mine" | "all"): Promise<TaskDTO[]> {
  assertStaff(user);
  const db = await createUserClient();
  let q = db.from("tasks").select(TASK_SELECT).eq("status", "open").order("due_at").limit(500);
  if (scope === "mine") q = q.eq("assignee_id", user.id);
  const { data, error } = await q;
  if (error) throw mapDbError(error);
  return mapTasks(data ?? []);
}

/** Границы «сегодня» по Алматы в UTC — для группировки задач. */
export function todayBounds(now = new Date()): { start: string; end: string } {
  const today = bizToday(now);
  return { start: bizWallTimeToUtc(today, "00:00").toISOString(), end: bizWallTimeToUtc(addDays(today, 1), "00:00").toISOString() };
}
