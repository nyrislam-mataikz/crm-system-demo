import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { QuoteBuilder, type BuilderInitial, type DoorDraft, type ItemDraft } from "@/components/quotes/quote-builder";
import { CHAT_TYPE_LABEL, allowedOutboundKinds } from "@/lib/chat/limits";
import { bizToday } from "@/lib/domain/dates";
import { canDeal, effectiveRole, seesMoney } from "@/lib/domain/policy";
import { QUOTE_CLIENT_MAX, QUOTE_OBJECT_MAX, cut, doorSpecFromDoor, priceDoor, quoteNumber, quoteTitle, type PriceRule, type QuoteLine } from "@/lib/domain/quotes";
import { requireRole } from "@/lib/server/auth";
import { listContactThreads } from "@/lib/server/dal/chats";
import { getDealCard, getDealMeasurement } from "@/lib/server/dal/deals";
import { listDoorWishes } from "@/lib/server/dal/door-wishes";
import { getMeasurement } from "@/lib/server/dal/measurements";
import { getQuote, listDealQuotes, listPriceRules } from "@/lib/server/dal/quotes";
import { AppError } from "@/lib/server/errors";

type Params = Promise<{ number: string }>;
type Search = Promise<{ from?: string | string[] }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { number } = await params;
  return { title: `Новое КП · сделка № ${number}` };
}

const VALID_DAYS = 14;

function plusDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

let seq = 0;
const key = () => `k${++seq}-${Math.random().toString(36).slice(2, 8)}`;

/** Черновик из готового КП: двери правятся как обычно, своя цена сохраняется только если отличалась от прайса. */
function fromQuote(lines: QuoteLine[], rules: PriceRule[]): Pick<BuilderInitial, "doors" | "items" | "hardware" | "install"> {
  const doors: DoorDraft[] = [];
  const items: ItemDraft[] = [];
  let hardware = false;
  let install = false;
  for (const l of lines) {
    if (l.kind === "door") {
      const auto = priceDoor(rules, l.spec).price;
      doors.push({ key: key(), spec: l.spec, qty: l.qty, price: auto === l.price ? null : l.price });
      if (l.hardware) hardware = true;
    } else if (l.code?.startsWith("hw.")) hardware = true;
    else if (l.code === "install.door") install = true;
    else items.push({ key: key(), name: l.name, details: l.details, size: l.size, qty: l.qty, unit: l.unit, price: l.price, code: l.code });
  }
  return { doors, items, hardware, install };
}

export default async function NewQuotePage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const user = await requireRole("admin", "manager");
  const { number: raw } = await params;
  const number = Number(raw);
  if (!/^\d{1,12}$/.test(raw) || !Number.isSafeInteger(number)) notFound();
  if (!seesMoney(user)) redirect(`/deals/${number}`);

  let deal;
  try {
    deal = await getDealCard(user, number);
  } catch (err) {
    if (err instanceof AppError && err.code === "not_found") notFound();
    throw err;
  }
  const facts = { owner_id: deal.ownerId, status: deal.status, has_prepayment: deal.financials.hasPrepayment, archived: deal.archived, shared: deal.shared };
  if (!canDeal(user, "edit", facts)) redirect(`/deals/${number}`);

  const fromRaw = (await searchParams).from;
  const from = typeof fromRaw === "string" && z.uuid().safeParse(fromRaw).success ? fromRaw : null;

  const [rules, brief, wishes, base, quotes, threads] = await Promise.all([
    listPriceRules(user),
    getDealMeasurement(user, deal.id),
    listDoorWishes(user, deal.id),
    from ? getQuote(user, from).catch(() => null) : Promise.resolve(null),
    listDealQuotes(user, deal.id),
    listContactThreads(user, deal.contact.id),
  ]);
  // двери из бланка — только у выполненного замера
  const measurement = brief?.status === "done" ? await getMeasurement(user, brief.id) : null;

  const today = bizToday();
  // в КП: имя клиента и объект (город и адрес сделки) — менеджер может поправить в генераторе
  const who = { clientName: cut(deal.contact.fullName, QUOTE_CLIENT_MAX), object: cut([deal.city, deal.address].filter(Boolean).join(", "), QUOTE_OBJECT_MAX) };
  // двери, известные по сделке (бланк замера или пожелания клиента), в КП сами не попадают — менеджер подставляет их кнопкой
  const installFromDeal = Boolean(measurement?.header.installationRequired ?? deal.installationRequired);
  let suggested: BuilderInitial["suggested"] = null;
  if (measurement && measurement.doors.length) {
    suggested = { label: "из бланка замера", install: installFromDeal, doors: measurement.doors.map((d) => ({ key: key(), spec: doorSpecFromDoor(d), qty: 1, price: null })) };
  } else if (wishes.length) {
    suggested = { label: "из пожеланий клиента", install: installFromDeal, doors: wishes.map((w) => ({ key: key(), spec: doorSpecFromDoor(w.door), qty: w.qty, price: null })) };
  }

  let initial: BuilderInitial;
  if (base && base.dealId === deal.id) {
    // «Новая версия на основе этого» — менеджер сам попросил взять позиции прошлого КП
    initial = {
      ...who,
      ...fromQuote(base.lines, rules),
      discountPercent: base.discountPercent.replace(/\.00$/, "").replace(/(\.\d)0$/, "$1").replace(/^0$/, ""),
      notes: base.notes ?? "",
      validUntil: plusDays(today, VALID_DAYS),
      source: `На основе ${quoteTitle(number, base.seq)}`,
      suggested: null,
    };
  } else {
    // новое КП — пустое, как в генераторе: в нём только то, что добавил менеджер
    initial = { ...who, doors: [], items: [], hardware: true, install: false, discountPercent: "", notes: "", validUntil: plusDays(today, VALID_DAYS), source: null, suggested };
  }

  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm">
        <a href={`/deals/${number}`} className="text-muted hover:text-ink">
          ← Сделка № {number}
        </a>
      </nav>
      <div className="mb-5">
        <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Коммерческое предложение</div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Новое КП · {deal.contact.fullName || "Без имени"}</h1>
        <p className="mt-1 text-sm text-muted">Добавьте двери и позиции — расчёт и итог считаются сразу. Цены — из прайса, любую можно поправить.</p>
      </div>
      <QuoteBuilder
        deal={{
          id: deal.id,
          number,
          nextNumber: quoteNumber(number, (quotes[0]?.seq ?? 0) + 1),
          today,
          managerName: user.fullName,
          prepaymentPercent: deal.prepaymentPercent,
          productionTermDays: deal.productionTermDays,
        }}
        rules={rules}
        initial={initial}
        threads={threads
          .filter((t) => allowedOutboundKinds(t.chatType).includes("document"))
          .map((t) => ({ id: t.id, label: t.chatType === "whatsapp" ? t.channelLabel : `${CHAT_TYPE_LABEL[t.chatType] ?? t.chatType} · ${t.channelLabel}` }))}
        canSend={canDeal(user, "send_message", facts)}
        canEditPrices={effectiveRole(user) === "admin"}
      />
    </div>
  );
}
