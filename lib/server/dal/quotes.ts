import "server-only";
import { z } from "zod";
import { DOOR_OPTIONS, QUOTE_COATINGS, QUOTE_UNITS, type PriceRule, type QuoteLine } from "@/lib/domain/quotes";
import { seesMoney } from "@/lib/domain/policy";
import { quoteLineSchema } from "@/lib/validation/quotes";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { forbidden, mapDbError, notFound } from "../errors";
import { createUserClient } from "../supabase/user";

// Чтение КП и прайса под RLS (менеджер — свои сделки; цех цен не видит).

const ruleRow = z.object({
  id: z.uuid(),
  code: z.string(),
  grp: z.enum(["door", "option", "hardware", "install", "other"]),
  label: z.string(),
  coating: z.enum(QUOTE_COATINGS).nullable(),
  leaves: z.union([z.literal(1), z.literal(2), z.literal(4)]).nullable(),
  max_height_mm: z.number().int().nullable(),
  option_code: z.enum(DOOR_OPTIONS).nullable(),
  hinges: z.union([z.literal(2), z.literal(3), z.literal(4)]).nullable(),
  unit: z.enum(QUOTE_UNITS),
  price: z.string(),
  sort: z.number().int(),
  active: z.boolean(),
  version: z.number().int(),
});

const RULE_SELECT = "id, code, grp, label, coating, leaves, max_height_mm, option_code, hinges, unit, price::text, sort, active, version";

function toRule(r: z.infer<typeof ruleRow>): PriceRule {
  return {
    id: r.id,
    code: r.code,
    grp: r.grp,
    label: r.label,
    coating: r.coating,
    leaves: r.leaves,
    maxHeightMm: r.max_height_mm,
    optionCode: r.option_code,
    hinges: r.hinges,
    unit: r.unit,
    price: r.price,
    sort: r.sort,
    active: r.active,
    version: r.version,
  };
}

function assertSeesPrices(user: SessionUser): void {
  assertStaff(user);
  if (!seesMoney(user)) throw forbidden();
}

/** Весь прайс (и убранные строки — для страницы руководителя). */
export async function listPriceRules(user: SessionUser, opts: { includeInactive?: boolean } = {}): Promise<PriceRule[]> {
  assertSeesPrices(user);
  const db = await createUserClient();
  let q = db.from("quote_price_rules").select(RULE_SELECT).order("sort").order("code");
  if (!opts.includeInactive) q = q.eq("active", true);
  const { data, error } = await q;
  if (error) throw mapDbError(error);
  return z.array(ruleRow).parse(data ?? []).map(toRule);
}

export type QuoteDTO = {
  id: string;
  dealId: string;
  seq: number;
  lines: QuoteLine[];
  discountPercent: string;
  subtotal: string;
  discountAmount: string;
  total: string;
  notes: string | null;
  validUntil: string | null;
  fileId: string;
  createdBy: string;
  creatorName: string | null;
  createdAt: string;
  /** последняя отправка клиенту */
  sentAt: string | null;
  sendsCount: number;
};

const quoteRow = z.object({
  id: z.uuid(),
  deal_id: z.uuid(),
  seq: z.number().int(),
  lines: z.array(quoteLineSchema),
  discount_percent: z.string(),
  subtotal: z.string(),
  discount_amount: z.string(),
  total: z.string(),
  notes: z.string().nullable(),
  valid_until: z.string().nullable(),
  file_id: z.uuid(),
  created_by: z.uuid(),
  created_at: z.string(),
  creator: z.object({ full_name: z.string() }).nullable(),
  sends: z.array(z.object({ created_at: z.string() })),
});

const QUOTE_SELECT =
  "id, deal_id, seq, lines, discount_percent::text, subtotal::text, discount_amount::text, total::text, notes, valid_until, file_id, created_by, created_at, " +
  "creator:profiles!quotes_created_by_fkey(full_name), sends:quote_sends(created_at)";

function toQuote(r: z.infer<typeof quoteRow>): QuoteDTO {
  const sent = r.sends.map((s) => s.created_at).sort();
  return {
    id: r.id,
    dealId: r.deal_id,
    seq: r.seq,
    lines: r.lines,
    discountPercent: r.discount_percent,
    subtotal: r.subtotal,
    discountAmount: r.discount_amount,
    total: r.total,
    notes: r.notes,
    validUntil: r.valid_until,
    fileId: r.file_id,
    createdBy: r.created_by,
    creatorName: r.creator?.full_name ?? null,
    createdAt: r.created_at,
    sentAt: sent.length ? sent[sent.length - 1]! : null,
    sendsCount: sent.length,
  };
}

export async function listDealQuotes(user: SessionUser, dealId: string): Promise<QuoteDTO[]> {
  if (!seesMoney(user)) return [];
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db.from("quotes").select(QUOTE_SELECT).eq("deal_id", dealId).order("seq", { ascending: false }).limit(50);
  if (error) throw mapDbError(error);
  return z.array(quoteRow).parse(data ?? []).map(toQuote);
}

/** КП, которое сотрудник видит (иначе 404). */
export async function getQuote(user: SessionUser, id: string): Promise<QuoteDTO> {
  assertSeesPrices(user);
  const db = await createUserClient();
  const { data, error } = await db.from("quotes").select(QUOTE_SELECT).eq("id", id).maybeSingle();
  if (error) throw mapDbError(error);
  const r = quoteRow.safeParse(data);
  if (!r.success) throw notFound();
  return toQuote(r.data);
}

