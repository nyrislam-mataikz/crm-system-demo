"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { archiveDealAction, moveDealStageAction, reassignDealAction, takeDealAction, updateDealCardAction } from "@/app/(crm)/deals/actions";
import { StageDot } from "@/components/deals/bits";
import { LostReasonDialog, type LostReasonOption } from "@/components/deals/lost-reason-dialog";
import { OfferAmountDialog } from "@/components/deals/offer-amount-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { formatMoney } from "@/lib/domain/money";
import { OFFER_STAGE_CODE, type ColorKey } from "@/lib/domain/stages";

type Stage = { id: string; name: string; colorKey: ColorKey; kind: "open" | "won" | "lost"; pipelineId: string; code: string | null };
type Pipeline = { id: string; name: string };
type Staff = { id: string; fullName: string; role: "admin" | "manager" | "measurer" };

export function DealHeader({
  deal,
  stages,
  pipelines,
  staff,
  lostReasons,
  currentUserId,
  isAdmin,
  canEditCard,
  canMove: canMoveStage,
  canTake,
  canReassign,
  offerHint = null,
  quoteHref = null,
}: {
  deal: {
    id: string;
    number: number;
    title: string;
    contactName: string;
    stageId: string;
    status: "open" | "won" | "lost";
    ownerId: string | null;
    ownerName: string | null;
    version: number;
    archived: boolean;
    lostReason: string | null;
    amoId: number | null;
    contractNumber: string | null;
    /** общая — видна всем менеджерам, пока её кто-нибудь не возьмёт */
    shared: boolean;
    /** сумма КП — подставляется в окно при переносе в «Коммерческое отправлено» */
    offerAmount: string | null;
  };
  /** подсказка в окне суммы КП (например, сумма последнего КП из генератора) */
  offerHint?: { amount: string; label: string } | null;
  /** «Составить КП» в шапке — генератор КП этой сделки (null — нет прав или цех) */
  quoteHref?: string | null;
  /** этапы всех воронок: сделку можно перевести и в другую воронку (например, «Заказ получен» → «Цех») */
  stages: Stage[];
  pipelines: Pipeline[];
  staff: Staff[];
  lostReasons: LostReasonOption[];
  currentUserId: string;
  isAdmin: boolean;
  /** имя клиента, название и номер договора — можно и в закрытой сделке */
  canEditCard: boolean;
  /** менять этап: своя открытая сделка (руководитель — и закрытую) */
  canMove: boolean;
  /** «Взять эту сделку»: без ответственного или общая */
  canTake: boolean;
  /** сменить ответственного — только руководитель */
  canReassign: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [lostTarget, setLostTarget] = useState<string | null>(null);
  const [offerTarget, setOfferTarget] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const stage = stages.find((s) => s.id === deal.stageId);
  const closed = deal.status !== "open";
  const canMove = canMoveStage && !deal.archived && (!closed || isAdmin);
  const managers = staff.filter((s) => s.role !== "measurer");
  const ownShared = deal.shared && deal.ownerId === currentUserId;
  function take() {
    if (deal.ownerId && deal.ownerId !== currentUserId && !window.confirm(`Сейчас ответственный — ${deal.ownerName ?? "другой сотрудник"}. Взять сделку себе?`)) return;
    run(() => takeDealAction({ dealId: deal.id }), ownShared ? "Сделка закреплена за вами" : "Сделка ваша");
  }

  function run<T>(fn: () => Promise<{ ok: true; data: T } | { ok: false; message: string }>, success?: string) {
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) toast.show(r.message, "error");
      else {
        if (success) toast.show(success, "success");
        router.refresh();
      }
    });
  }

  return (
    <div className="mb-5">
      <div className="flex flex-wrap items-center gap-2 text-sm text-subtle">
        <span className="font-semibold">{formatDealNumber(deal.number)}</span>
        {deal.contractNumber ? <Badge tone="accent">Договор № {deal.contractNumber}</Badge> : null}
        {deal.amoId ? <Badge>из amoCRM</Badge> : null}
        {deal.archived ? <Badge tone="danger">В архиве</Badge> : null}
        {deal.status === "won" ? <Badge tone="success">Завершена</Badge> : null}
        {deal.status === "lost" ? <Badge tone="danger">Отказ{deal.lostReason ? `: ${deal.lostReason}` : ""}</Badge> : null}
        {deal.shared ? (
          <Badge tone="warning" title="Сделка была до раздачи: её видят все менеджеры, пока кто-нибудь не возьмёт">
            Общая
          </Badge>
        ) : null}
      </div>
      {editing ? (
        <form
          className="mt-3 rounded-lg border border-rule bg-raised p-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            setErrors({});
            startTransition(async () => {
              const r = await updateDealCardAction({
                dealId: deal.id,
                version: deal.version,
                contactName: String(f.get("contactName") ?? ""),
                title: String(f.get("title") ?? ""),
                contractNumber: String(f.get("contractNumber") ?? ""),
              });
              if (!r.ok) {
                setErrors(r.fieldErrors ?? {});
                toast.show(r.message, "error");
                return;
              }
              setEditing(false);
              toast.show("Сохранено", "success");
              router.refresh();
            });
          }}
        >
          <fieldset disabled={pending} className="grid gap-x-4 sm:grid-cols-3">
            <Field label="Имя клиента" htmlFor="dh-name" error={errors.contactName?.[0]}>
              <Input id="dh-name" name="contactName" defaultValue={deal.contactName} maxLength={120} autoFocus />
            </Field>
            <Field label="Название сделки" htmlFor="dh-title" error={errors.title?.[0]}>
              <Input id="dh-title" name="title" defaultValue={deal.title} maxLength={160} placeholder="Например: 3 скрытые двери, ЖК «Нурсая»" />
            </Field>
            <Field label="Номер договора" htmlFor="dh-contract" error={errors.contractNumber?.[0]} hint="По нему сделку найдёт поиск">
              <Input id="dh-contract" name="contractNumber" defaultValue={deal.contractNumber ?? ""} maxLength={60} />
            </Field>
          </fieldset>
          <div className="flex gap-2">
            <Button type="submit" size="sm" loading={pending}>
              Сохранить
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(false)}>
              Отмена
            </Button>
          </div>
        </form>
      ) : (
        <>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3">
            <h1 className="font-display text-2xl font-semibold tracking-display sm:text-3xl">{deal.contactName || deal.title || "Без имени"}</h1>
            {canEditCard ? (
              <button type="button" onClick={() => setEditing(true)} className="text-sm font-semibold text-accent hover:underline">
                {deal.contractNumber ? "Изменить" : "Изменить · № договора"}
              </button>
            ) : null}
          </div>
          {deal.title && deal.contactName ? <p className="mt-1 text-muted">{deal.title}</p> : null}
        </>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2 rounded-pill border border-rule bg-raised py-1 pl-3 pr-1">
          {stage ? <StageDot colorKey={stage.colorKey} /> : null}
          <label htmlFor="deal-stage" className="sr-only">
            Этап
          </label>
          <Select
            id="deal-stage"
            inline
            bare
            value={deal.stageId}
            disabled={!canMove || pending}
            onChange={(e) => {
              const to = stages.find((s) => s.id === e.target.value);
              if (!to || to.id === deal.stageId) return;
              if (to.kind === "lost") {
                setLostTarget(to.id);
                e.target.value = deal.stageId;
                return;
              }
              if (to.code === OFFER_STAGE_CODE) {
                setOfferTarget(to.id);
                e.target.value = deal.stageId;
                return;
              }
              run(() => moveDealStageAction({ dealId: deal.id, toStageId: to.id, version: deal.version }));
            }}
          >
            {pipelines.length > 1
              ? pipelines.map((p) => (
                  <optgroup key={p.id} label={p.name}>
                    {stages
                      .filter((s) => s.pipelineId === p.id)
                      .map((s) => (
                        <option key={s.id} value={s.id} disabled={closed && s.kind !== "open" && s.id !== deal.stageId}>
                          {s.name}
                        </option>
                      ))}
                  </optgroup>
                ))
              : stages.map((s) => (
                  <option key={s.id} value={s.id} disabled={closed && s.kind !== "open" && s.id !== deal.stageId}>
                    {s.name}
                  </option>
                ))}
          </Select>
        </div>

        {deal.ownerId ? (
          canReassign ? (
            <div className="flex items-center gap-2 rounded-pill border border-rule bg-raised py-1 pl-3 pr-1 text-sm">
              <span className="text-subtle">Ответственный:</span>
              <label htmlFor="deal-owner" className="sr-only">
                Ответственный
              </label>
              <Select
                id="deal-owner"
                inline
            bare
                value={deal.ownerId}
                disabled={pending}
                onChange={(e) => {
                  const ownerId = e.target.value;
                  if (!window.confirm("Передать сделку другому сотруднику?")) {
                    e.target.value = deal.ownerId ?? "";
                    return;
                  }
                  run(() => reassignDealAction({ dealId: deal.id, ownerId, version: deal.version }), "Сделка передана");
                }}
              >
                {managers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.fullName}
                  </option>
                ))}
              </Select>
            </div>
          ) : (
            <span className="rounded-pill border border-rule px-3 py-1.5 text-sm">
              <span className="text-subtle">Ответственный: </span>
              <span className="font-semibold">{deal.ownerName}</span>
            </span>
          )
        ) : canTake ? (
          <Button size="sm" loading={pending} onClick={take}>
            Взять эту сделку
          </Button>
        ) : null}

        {deal.shared && deal.ownerId && canTake ? (
          <Button size="sm" variant={ownShared ? "secondary" : "primary"} loading={pending} onClick={take}>
            {ownShared ? "Оставить за собой" : "Взять эту сделку"}
          </Button>
        ) : null}

        {quoteHref ? (
          <Link href={quoteHref} className={buttonClass("primary", "sm")}>
            Составить КП
          </Link>
        ) : null}

        {isAdmin && !deal.archived ? (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            disabled={pending}
            onClick={() => {
              if (!window.confirm("Убрать сделку в архив? Она исчезнет с доски, но останется в базе.")) return;
              run(() => archiveDealAction({ dealId: deal.id, version: deal.version }), "Сделка в архиве");
            }}
          >
            В архив
          </Button>
        ) : null}
      </div>

      {deal.shared && !isAdmin ? (
        <p className="mt-3 text-sm text-muted">
          {ownShared
            ? "Общая сделка: пока её видят все менеджеры. Нажмите «Оставить за собой» — и она останется только у вас."
            : "Общая сделка: её видят все менеджеры, пока кто-нибудь не возьмёт. Вести её (этап, оплаты, переписку) может только ответственный — возьмите её, если клиент ваш."}
        </p>
      ) : null}

      <LostReasonDialog
        open={lostTarget !== null}
        reasons={lostReasons}
        pending={pending}
        onCancel={() => setLostTarget(null)}
        onConfirm={(reasonId, comment) => {
          const to = lostTarget;
          setLostTarget(null);
          if (!to) return;
          run(() => moveDealStageAction({ dealId: deal.id, toStageId: to, version: deal.version, lostReasonId: reasonId, lostComment: comment || undefined }));
        }}
      />
      <OfferAmountDialog
        open={offerTarget !== null}
        initial={deal.offerAmount ?? offerHint?.amount ?? null}
        hint={offerHint ? `${offerHint.label}: ${formatMoney(offerHint.amount)}` : undefined}
        pending={pending}
        onCancel={() => setOfferTarget(null)}
        onConfirm={(offerAmount) => {
          const to = offerTarget;
          setOfferTarget(null);
          if (!to) return;
          run(() => moveDealStageAction({ dealId: deal.id, toStageId: to, version: deal.version, offerAmount }));
        }}
      />
    </div>
  );
}
