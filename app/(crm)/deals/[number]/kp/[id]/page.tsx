import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { QuoteView } from "@/components/quotes/quote-view";
import { CHAT_TYPE_LABEL, allowedOutboundKinds } from "@/lib/chat/limits";
import { canDeal, seesMoney } from "@/lib/domain/policy";
import { quoteTitle } from "@/lib/domain/quotes";
import { requireRole } from "@/lib/server/auth";
import { listContactThreads } from "@/lib/server/dal/chats";
import { getDealCard } from "@/lib/server/dal/deals";
import { getQuote } from "@/lib/server/dal/quotes";
import { AppError } from "@/lib/server/errors";

type Params = Promise<{ number: string; id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { number } = await params;
  return { title: `КП по сделке № ${number}` };
}

export default async function QuotePage({ params }: { params: Params }) {
  const user = await requireRole("admin", "manager");
  const { number: raw, id } = await params;
  const number = Number(raw);
  if (!/^\d{1,12}$/.test(raw) || !Number.isSafeInteger(number) || !z.uuid().safeParse(id).success) notFound();
  if (!seesMoney(user)) redirect(`/deals/${number}`);

  let deal;
  try {
    deal = await getDealCard(user, number);
  } catch (err) {
    if (err instanceof AppError && err.code === "not_found") notFound();
    throw err;
  }
  let quote;
  try {
    quote = await getQuote(user, id);
  } catch (err) {
    if (err instanceof AppError && err.code === "not_found") notFound();
    throw err;
  }
  if (quote.dealId !== deal.id) notFound();

  const threads = await listContactThreads(user, deal.contact.id);
  const facts = { owner_id: deal.ownerId, status: deal.status, has_prepayment: deal.financials.hasPrepayment, archived: deal.archived, shared: deal.shared };

  return (
    <div className="mx-auto max-w-6xl">
      <nav className="mb-3 text-sm">
        <a href={`/deals/${number}`} className="text-muted hover:text-ink">
          ← Сделка № {number}
        </a>
      </nav>
      <div className="mb-5">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Коммерческое предложение</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">
          {quoteTitle(number, quote.seq)} · {deal.contact.fullName || "Без имени"}
        </h1>
      </div>
      <QuoteView
        quote={quote}
        dealNumber={number}
        threads={threads
          .filter((t) => allowedOutboundKinds(t.chatType).includes("document"))
          .map((t) => ({ id: t.id, label: t.chatType === "whatsapp" ? t.channelLabel : `${CHAT_TYPE_LABEL[t.chatType] ?? t.chatType} · ${t.channelLabel}` }))}
        canSend={canDeal(user, "send_message", facts)}
        canCreate={canDeal(user, "edit", facts)}
      />
    </div>
  );
}
