"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { bizToday } from "@/lib/domain/dates";
import { seesMoney } from "@/lib/domain/policy";
import { OPTIONS_BY_COATING, quoteFilename, quoteNumber, quoteTotals, withKit, type QuoteLine } from "@/lib/domain/quotes";
import { createQuoteSchema, sendQuoteSchema } from "@/lib/validation/quotes";
import { defineAction } from "@/lib/server/action";
import { assertDealAccess, assertThreadAccess } from "@/lib/server/authz";
import { derivedUuid, sendMedia } from "@/lib/server/chat/send";
import { listDealQuotes, getQuote } from "@/lib/server/dal/quotes";
import { discardUploadedFile, getDealFileForUser, readDealPdf, uploadDealFile } from "@/lib/server/deal-files";
import { AppError, forbidden, mapDbError, notFound } from "@/lib/server/errors";
import { errorFields, log } from "@/lib/server/log";
import { renderQuotePdf } from "@/lib/server/quotes/pdf";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { createUserClient } from "@/lib/server/supabase/user";

const STAFF = ["admin", "manager"] as const;

const dealRow = z.object({
  number: z.number(),
  production_term_days: z.number().int().nullable(),
  prepayment_percent: z.string(),
  address: z.string().nullable(),
  city: z.string().nullable(),
  contact: z.object({ id: z.uuid(), full_name: z.string(), phone_e164: z.string().nullable() }),
});

/** Сделка и клиент для шапки КП — под RLS (менеджер видит только свои сделки). */
async function loadDealForQuote(dealId: string) {
  const db = await createUserClient();
  const { data, error } = await db
    .from("deals")
    .select("number, production_term_days, prepayment_percent::text, address, city, contact:contacts(id, full_name, phone_e164)")
    .eq("id", dealId)
    .maybeSingle();
  if (error) throw mapDbError(error);
  const r = dealRow.safeParse(data);
  if (!r.success) throw notFound();
  return r.data;
}

/** Объект в КП по умолчанию — город и адрес из сделки. */
function dealObject(info: { city: string | null; address: string | null }): string | null {
  return [info.city, info.address].filter(Boolean).join(", ") || null;
}

/** Опции и пункты комплектации, которых у этого покрытия не бывает, в КП не попадают (даже если пришли из формы). */
function cleanLines(lines: QuoteLine[]): QuoteLine[] {
  return lines.map((l) => {
    if (l.kind !== "door") return l;
    const spec = { ...l.spec, options: l.spec.options.filter((o) => OPTIONS_BY_COATING[l.spec.coating].includes(o)) };
    return { ...l, spec: spec.kit === undefined ? spec : withKit(spec, spec.kit) };
  });
}

/**
 * Составить КП: позиции и цены — снимок на сейчас; PDF кладётся в файлы сделки, номер КП выдаётся под замком сделки.
 * Цены менеджер может поправить вручную — это замысел КП (например, скидка по договорённости); кто составил, видно в журнале.
 */
export const createQuoteAction = defineAction({
  name: "quotes.create",
  schema: createQuoteSchema,
  roles: STAFF,
  rateLimit: { scope: "quote_create", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    if (!seesMoney(user)) throw forbidden();
    const deal = await assertDealAccess(user, input.dealId, "edit");
    const today = bizToday();
    if (input.validUntil && input.validUntil < today) throw new AppError("invalid", "Срок действия КП уже прошёл.");

    const info = await loadDealForQuote(deal.id);
    const lines = cleanLines(input.lines);
    const totals = quoteTotals(lines, input.discountPercent);
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });

    // номер КП напечатан в PDF, поэтому PDF собирается под предполагаемый номер, а база подтверждает его под замком
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await listDealQuotes(user, deal.id);
      const seq = (existing[0]?.seq ?? 0) + 1;
      const number = quoteNumber(deal.number, seq);
      const bytes = await renderQuotePdf({
        number,
        date: today,
        validUntil: input.validUntil,
        client: {
          name: input.clientName === undefined ? info.contact.full_name : (input.clientName ?? ""),
          phone: info.contact.phone_e164,
          address: input.object === undefined ? dealObject(info) : input.object,
        },
        manager: { name: user.fullName },
        lines,
        discountPercent: input.discountPercent,
        totals,
        notes: input.notes,
        // условия оплаты — как договорились по этой сделке
        prepaymentPercent: info.prepayment_percent,
        productionTermDays: info.production_term_days,
        cover: input.cover ?? true,
        techSpec: input.techSpec ?? true,
      });
      const file = await uploadDealFile(
        user,
        { dealId: deal.id, bytes, declaredMime: "application/pdf", filename: quoteFilename(deal.number, seq), note: `КП № ${number}`, kind: "quote" },
        requestId,
      );
      const { data, error } = await admin.rpc("svc_create_quote", {
        p_actor: user.id,
        p_deal_id: deal.id,
        p_seq: seq,
        p_lines: lines,
        p_discount_percent: input.discountPercent,
        p_subtotal: totals.subtotal,
        p_notes: input.notes,
        p_valid_until: input.validUntil,
        p_file_id: file.id,
      });
      if (error) {
        // КП не записано — PDF не должен висеть ни в файлах сделки, ни в хранилище
        await discardUploadedFile(user, file.id, requestId);
        if (/guard:quote_seq/.test(error.message ?? "") && attempt < 2) continue;
        throw mapDbError(error);
      }
      const quoteId = z.uuid().parse(data);
      revalidatePath(`/deals/${deal.number}`);
      return { quoteId, number, dealNumber: deal.number };
    }
    throw new AppError("conflict", "Не удалось присвоить номер КП. Попробуйте ещё раз.");
  },
});

/** Отправить PDF КП клиенту в чат сделки (как файл; подпись — отдельной строкой). Повтор с тем же clientMsgId не шлёт второй раз. */
export const sendQuoteAction = defineAction({
  name: "quotes.send",
  schema: sendQuoteSchema,
  roles: STAFF,
  rateLimit: { scope: "quote_send", max: 30, windowSec: 60 },
  handler: async (input, { user, requestId }) => {
    if (!seesMoney(user)) throw forbidden();
    const quote = await getQuote(user, input.quoteId);
    const deal = await assertDealAccess(user, quote.dealId, "send_message");
    const thread = await assertThreadAccess(user, input.threadId, "send");
    const info = await loadDealForQuote(deal.id);
    // чат должен быть этого же клиента: КП чужому человеку не уходит
    if (thread.contactId !== info.contact.id) throw forbidden();

    const file = await getDealFileForUser(user, quote.fileId);
    if (!file) throw notFound();
    const bytes = await readDealPdf(file.path, requestId);
    if (!bytes) throw new AppError("internal", "Не удалось прочитать PDF. Попробуйте ещё раз.");

    const number = quoteNumber(deal.number, quote.seq);
    // свой id отправления на каждое КП: повтор того же нажатия не отправит второй раз, а чужое сообщение с тем же id в журнал не попадёт
    const clientMsgId = derivedUuid(input.clientMsgId, `quote:${quote.id}`);
    const sent = await sendMedia(
      user,
      { threadId: thread.id, clientMsgId, bytes, declaredMime: "application/pdf", filename: file.filename ?? quoteFilename(deal.number, quote.seq), caption: `Коммерческое предложение № ${number}` },
      requestId,
    );
    if (sent.status !== "failed") {
      const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
      const { error } = await admin.from("quote_sends").insert({ quote_id: quote.id, thread_id: thread.id, message_id: sent.messageId, sent_by: user.id });
      // повтор того же отправления — запись уже есть (одно сообщение — одна запись)
      if (error && error.code !== "23505") log.error("quote_send_log_failed", { request_id: requestId, ...errorFields(error) });
    }
    revalidatePath(`/deals/${deal.number}`);
    revalidatePath(`/deals/${deal.number}/kp/${quote.id}`);
    return sent;
  },
});
