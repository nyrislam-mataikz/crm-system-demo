import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AddPhone } from "@/components/deal/add-phone";
import { BlankHeaderForm } from "@/components/deal/blank-header-form";
import { DealHeader } from "@/components/deal/deal-header";
import { DealLayout } from "@/components/deal/deal-layout";
import { DoorWishesPanel } from "@/components/deal/door-wishes-panel";
import { ExtraOrdersPanel } from "@/components/deal/extra-orders-panel";
import { FilesPanel } from "@/components/deal/files-panel";
import { LeaveWithoutTaskGuard } from "@/components/deal/leave-without-task-guard";
import { MoneyPanel } from "@/components/deal/money-panel";
import { QuotesPanel } from "@/components/deal/quotes-panel";
import { TasksPanel } from "@/components/deal/tasks-panel";
import { Timeline } from "@/components/deal/timeline";
import { CallButton } from "@/components/calls/call-button";
import { DealChat } from "@/components/inbox/deal-chat";
import { SOURCE_LABEL } from "@/components/deals/bits";
import { MeasurementPanel } from "@/components/measurements/measurement-panel";
import { Card, CardHeader } from "@/components/ui/card";
import { bizToday, formatDateRu, toBizParts } from "@/lib/domain/dates";
import { measurementBadge } from "@/lib/domain/measurement";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { formatPhone } from "@/lib/domain/phone";
import { canDeal, seesMoney } from "@/lib/domain/policy";
import { requireRole } from "@/lib/server/auth";
import { AppError } from "@/lib/server/errors";
import { getDealCard, getDealMeasurement, getDealTimeline, listDealTasks, listPayments } from "@/lib/server/dal/deals";
import { listMeasurers } from "@/lib/server/dal/measurements";
import { listActiveStaff, listLostReasons, listPipelines, listStages } from "@/lib/server/dal/stages";
import { CHAT_TYPE_LABEL, canWriteFirst } from "@/lib/chat/limits";
import { listChannels, listContactThreads } from "@/lib/server/dal/chats";
import { listDealFiles } from "@/lib/server/deal-files";
import { listExtraOrders } from "@/lib/server/dal/extra-orders";
import { listDoorWishes } from "@/lib/server/dal/door-wishes";
import { listDealQuotes } from "@/lib/server/dal/quotes";
import { quoteTitle } from "@/lib/domain/quotes";

type Params = Promise<{ number: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { number } = await params;
  return { title: `Сделка ${formatDealNumber(number)}` };
}

export default async function DealPage({ params }: { params: Params }) {
  const user = await requireRole("admin", "manager");
  const { number: raw } = await params;
  const number = Number(raw);
  if (!/^\d{1,12}$/.test(raw) || !Number.isSafeInteger(number)) notFound();

  let deal;
  try {
    deal = await getDealCard(user, number);
  } catch (err) {
    if (err instanceof AppError && err.code === "not_found") notFound();
    throw err;
  }

  const [stages, lostReasons, staff, payments, measurement, tasks, timeline, chatThreads, channels, measurers, pipelines, files, extraOrders, doorWishes, quotes] = await Promise.all([
    listStages({ includeArchived: true, all: true }),
    listLostReasons(),
    listActiveStaff(),
    listPayments(user, deal.id),
    getDealMeasurement(user, deal.id),
    listDealTasks(user, deal.id),
    getDealTimeline(user, deal.id),
    listContactThreads(user, deal.contact.id),
    listChannels(user),
    listMeasurers(user),
    listPipelines(),
    listDealFiles(user, deal.id),
    listExtraOrders(user, deal.id),
    listDoorWishes(user, deal.id),
    listDealQuotes(user, deal.id),
  ]);

  const facts = { owner_id: deal.ownerId, status: deal.status, has_prepayment: deal.financials.hasPrepayment, archived: deal.archived, shared: deal.shared };
  const canEdit = canDeal(user, "edit", facts);
  const canEditAmount = canEdit && (!deal.financials.hasPrepayment || canDeal(user, "edit_amount_after_prepayment", facts));
  const isAdmin = user.role === "admin";
  // цех цены не видит: ни суммы, ни оплат, ни сумм доп. заказов (сервер их и не отдаёт)
  const money = seesMoney(user);
  const today = bizToday();
  const dealOpen = deal.status === "open" && !deal.archived;
  // сумма последнего КП из генератора — подсказка в окне «Сумма КП» при переносе в «Коммерческое отправлено»
  const lastQuote = money ? quotes[0] : undefined;
  // «Задача не поставлена — точно выйти?» — ответственному менеджеру его открытой сделки (руководителя и цех не дёргаем)
  const warnLeave = dealOpen && deal.ownerId === user.id && user.role === "manager" && user.team !== "workshop" && !tasks.some((t) => t.status === "open");
  const measurementDate = measurement?.scheduledStart ? formatDateRu(toBizParts(new Date(measurement.scheduledStart)).date) : null;

  return (
    <DealLayout
      header={
        <>
          <nav className="mb-3 text-sm">
            <Link href="/deals" className="text-muted hover:text-ink">
              ← Сделки
            </Link>
          </nav>

          <DealHeader
            deal={{
              id: deal.id,
              number: deal.number,
              title: deal.title,
              contactName: deal.contact.fullName,
              stageId: deal.stageId,
              status: deal.status,
              ownerId: deal.ownerId,
              ownerName: deal.ownerName,
              version: deal.version,
              archived: deal.archived,
              lostReason: deal.lostReason,
              amoId: deal.amoId,
              contractNumber: deal.contractNumber,
              shared: deal.shared,
              offerAmount: deal.offerAmount,
            }}
            stages={stages
              .filter((s) => !s.archived || s.id === deal.stageId)
              .map((s) => ({ id: s.id, name: s.name, colorKey: s.colorKey, kind: s.kind, pipelineId: s.pipelineId, code: s.code }))}
            pipelines={pipelines.map((p) => ({ id: p.id, name: p.name }))}
            staff={staff}
            lostReasons={lostReasons}
            currentUserId={user.id}
            isAdmin={isAdmin}
            canEditCard={canDeal(user, "edit_card", facts)}
            canMove={canDeal(user, "move_stage", facts) || canDeal(user, "reopen", facts)}
            canTake={canDeal(user, "take", facts)}
            canReassign={canDeal(user, "reassign", facts)}
            offerHint={lastQuote ? { amount: lastQuote.total, label: quoteTitle(deal.number, lastQuote.seq) } : null}
            quoteHref={money && canEdit && dealOpen ? `/deals/${deal.number}/kp/new` : null}
          />
        </>
      }
      main={
        <>
          {/* задачи — первым блоком: следующий шаг по сделке виден сразу; нет задачи — блок оранжевый */}
          <TasksPanel
            dealId={deal.id}
            tasks={tasks.map((t) => ({ id: t.id, title: t.title, dueAt: t.dueAt, status: t.status, assigneeName: t.assigneeName, version: t.version }))}
            staff={staff.filter((s) => s.role !== "measurer")}
            currentUserId={user.id}
            canAdd={canDeal(user, "add_task", facts)}
            dealOpen={dealOpen}
          />
          <LeaveWithoutTaskGuard active={warnLeave} />

          <Card>
            <CardHeader eyebrow="Клиент" title={deal.contact.fullName || "Без имени"} />
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 p-5 text-sm">
              {deal.contact.phone ? (
                [deal.contact.phone, ...deal.contact.phonesExtra].map((phone) => (
                  <span key={phone} className="inline-flex items-center gap-1">
                    <a href={`tel:${phone}`} className="font-semibold text-accent hover:underline">
                      {formatPhone(phone)}
                    </a>
                    {canDeal(user, "send_message", facts) ? <CallButton phone={phone} dealId={deal.id} label="Позвонить" /> : null}
                  </span>
                ))
              ) : (
                <span className="text-subtle">Телефон не указан</span>
              )}
              {deal.contact.messengerName && deal.contact.messengerName !== deal.contact.fullName ? (
                <span className="text-muted">В мессенджере: {deal.contact.messengerName}</span>
              ) : null}
              {deal.contact.companyName ? <span className="text-muted">{deal.contact.companyName}</span> : null}
              <span className="text-muted">Источник: {SOURCE_LABEL[deal.source] ?? deal.source}</span>
              <Link href={`/contacts/${deal.contact.id}`} className="text-accent hover:underline">
                Карточка клиента →
              </Link>
              {/* второй номер (мама и сын — один заказ): номер другого клиента объединяет его сделки с этой */}
              {canEdit ? <AddPhone dealId={deal.id} currentUserId={user.id} /> : null}
            </div>
          </Card>

          <BlankHeaderForm
            deal={{
              id: deal.id,
              number: deal.number,
              version: deal.version,
              contactName: deal.contact.fullName,
              contactPhone: deal.contact.phone,
              city: deal.city,
              address: deal.address,
              doorsCount: deal.doorsCount,
              productionTermDays: deal.productionTermDays,
              installationRequired: deal.installationRequired,
              comment: deal.comment,
              measurementDate,
              orderSummary: deal.orderSummary,
            }}
            editable={canEdit}
          />

          <DoorWishesPanel dealId={deal.id} wishes={doorWishes} canEdit={canDeal(user, "edit_card", facts)} />

          {money ? <QuotesPanel dealNumber={deal.number} quotes={quotes} canCreate={canEdit} /> : null}

          <FilesPanel
            dealId={deal.id}
            files={files}
            currentUserId={user.id}
            isAdmin={isAdmin}
            canUpload={canDeal(user, "upload", facts)}
            canContract={canDeal(user, "edit_money", facts)}
            canReceipt={money && canDeal(user, "edit_money", facts)}
          />

          <ExtraOrdersPanel
            dealId={deal.id}
            orders={extraOrders}
            dealAmount={deal.amount}
            currentUserId={user.id}
            isAdmin={isAdmin}
            showMoney={money}
            canAdd={canDeal(user, "edit_money", facts)}
          />

          <MeasurementPanel
            dealId={deal.id}
            measurement={measurement}
            badge={measurementBadge(measurement ? { status: measurement.status, dueOn: measurement.dueOn, start: measurement.scheduledStart, durationMin: measurement.durationMin } : null, today)}
            measurers={measurers}
            canManage={canDeal(user, "create_measurement", facts)}
            today={today}
          />

          {money ? (
          <MoneyPanel
            deal={{
              id: deal.id,
              version: deal.version,
              amount: deal.amount,
              prepaymentPercent: deal.prepaymentPercent,
              netPaid: deal.financials.netPaid,
              hasPrepayment: deal.financials.hasPrepayment,
              offerAmount: deal.offerAmount,
            }}
            payments={payments}
            receipts={files.filter((f) => f.kind === "receipt")}
            canAttach={canDeal(user, "edit_money", facts)}
            canEditAmount={canEditAmount}
            canEditOffer={canEdit && canDeal(user, "edit_money", facts)}
            canRecord={canDeal(user, "record_payment", facts)}
            canReverse={canDeal(user, "reverse_payment", facts)}
          />
          ) : null}

        </>
      }
      chat={
        channels.length ? (
          <DealChat
            leadsAll={isAdmin || user.team === "workshop"}
            dealId={deal.id}
            threads={chatThreads.map((t) => ({
              id: t.id,
              label: t.chatType === "whatsapp" ? t.channelLabel : `${CHAT_TYPE_LABEL[t.chatType] ?? t.chatType} · ${t.channelLabel}`,
            }))}
            channels={channels
              .filter((c) => c.enabled && c.state === "active" && canWriteFirst(c.transport))
              .map((c) => ({ id: c.id, label: c.label, isDefault: c.isDefault }))}
            stages={stages.map((s) => ({ id: s.id, name: s.name, colorKey: s.colorKey }))}
            currentUserId={user.id}
            canStart={canDeal(user, "send_message", facts)}
            hasContactPhone={Boolean(deal.contact.phone)}
          />
        ) : null
      }
      side={
        <Timeline
          dealId={deal.id}
          items={timeline}
          canAddNote={canDeal(user, "add_note", facts)}
          people={staff.filter((s) => s.id !== user.id).map((s) => ({ id: s.id, name: s.fullName }))}
        />
      }
    />
  );
}
