"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { recordPaymentAction, reversePaymentAction, updateDealAction } from "@/app/(crm)/deals/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { bizToday, formatDateRu } from "@/lib/domain/dates";
import { formatMoney, groupThousands, parseMoneyInput, percentOf, toTiyn, fromTiyn } from "@/lib/domain/money";
import type { DealFileDTO } from "@/lib/domain/deal-files";
import { FilePreview } from "./file-preview";
import { uploadDealFile } from "./upload-deal-file";

const RECEIPT_ACCEPT = "image/*,application/pdf";

type Payment = {
  id: string;
  kind: "prepayment" | "balance" | "refund" | "reversal";
  amount: string;
  method: "cash" | "kaspi" | "card" | "bank_transfer" | "other";
  paidOn: string;
  comment: string | null;
  reversed: boolean;
  needsReceipt: boolean;
  receiptIds: string[];
};

/** Оплата ждёт чек: внесена менеджером (после 18.11), не сторнирована и чека ещё нет. */
const missingReceipt = (p: Payment) => p.needsReceipt && !p.reversed && p.receiptIds.length === 0;

const KIND_LABEL: Record<Payment["kind"], string> = { prepayment: "Предоплата", balance: "Доплата", refund: "Возврат", reversal: "Сторно" };
const METHOD_LABEL: Record<Payment["method"], string> = { cash: "Наличные", kaspi: "Kaspi", card: "Карта", bank_transfer: "Перевод", other: "Другое" };

function Tile({ label, value, tone }: { label: string; value: string; tone?: "success" | "warning" }) {
  return (
    <div className="rounded-md bg-sunken px-4 py-3">
      <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">{label}</div>
      <div className={`mt-1 text-lg font-semibold tracking-tight ${tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : ""}`}>{value}</div>
    </div>
  );
}

export function MoneyPanel({
  deal,
  payments,
  receipts,
  canEditAmount,
  canRecord,
  canReverse,
  canAttach,
  canEditOffer = false,
}: {
  deal: { id: string; version: number; amount: string | null; prepaymentPercent: string; netPaid: string; hasPrepayment: boolean; offerAmount?: string | null };
  payments: Payment[];
  /** файлы-чеки сделки — для просмотра */
  receipts: DealFileDTO[];
  canEditAmount: boolean;
  canRecord: boolean;
  /** Руководитель или сотрудник с правом сторно. */
  canReverse: boolean;
  /** прикрепить чек к оплате: ведёт сделку и видит деньги */
  canAttach: boolean;
  /** сумма коммерческого предложения: ответственный по открытой сделке */
  canEditOffer?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [amount, setAmount] = useState(deal.amount ? deal.amount.replace(/\.00$/, "") : "");
  const [percentValue, setPercentValue] = useState(deal.prepaymentPercent.replace(/\.00$/, ""));
  const [offer, setOffer] = useState(deal.offerAmount ? deal.offerAmount.replace(/\.00$/, "") : "");
  // сумму КП меняет и окно переноса в «Коммерческое отправлено» — после обновления страницы поле берёт новую
  const [offerFromServer, setOfferFromServer] = useState(deal.offerAmount ?? null);
  if ((deal.offerAmount ?? null) !== offerFromServer) {
    setOfferFromServer(deal.offerAmount ?? null);
    setOffer(deal.offerAmount ? deal.offerAmount.replace(/\.00$/, "") : "");
  }
  const [payOpen, setPayOpen] = useState(false);
  const [reverseId, setReverseId] = useState<string | null>(null);
  const [previewAt, setPreviewAt] = useState<number | null>(null);
  const [attaching, setAttaching] = useState<string | null>(null);
  const missing = payments.filter(missingReceipt).length;

  function attach(paymentId: string, file: File | undefined) {
    if (!file) return;
    setAttaching(paymentId);
    void uploadDealFile(deal.id, file, { kind: "receipt", paymentId })
      .then(() => {
        toast.show("Чек прикреплён", "success");
        router.refresh();
      })
      .catch((e: unknown) => toast.show(e instanceof Error ? e.message : "Не удалось прикрепить чек.", "error"))
      .finally(() => setAttaching(null));
  }

  const required = deal.amount ? percentOf(deal.amount, deal.prepaymentPercent) : null;
  const remaining = deal.amount ? fromTiyn(toTiyn(deal.amount) - toTiyn(deal.netPaid)) : null;
  const prepaymentDone = required ? toTiyn(deal.netPaid) >= toTiyn(required) : false;

  return (
    // id — якорь для кнопки «+ Чек» в блоке файлов: чек прикрепляется к оплате, сюда и ведём (подсветка — :target)
    <Card id="money" className="scroll-mt-20 target:ring-2 target:ring-accent">
      <CardHeader eyebrow="Деньги" title="Сумма и оплаты" actions={canRecord ? <Button size="sm" onClick={() => setPayOpen(true)}>Внести оплату</Button> : null} />
      <div className="space-y-5 p-5">
        <form
          className="grid gap-x-4 sm:grid-cols-[1fr_140px_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            startTransition(async () => {
              const r = await updateDealAction({ dealId: deal.id, version: deal.version, amount: amount || null, prepaymentPercent: percentValue });
              if (!r.ok) toast.show(r.message, "error");
              else {
                toast.show("Сумма сохранена", "success");
                router.refresh();
              }
            });
          }}
        >
          <Field label="Сумма заказа, ₸" htmlFor="mp-amount" className="mb-3 sm:mb-0">
            <Input id="mp-amount" inputMode="decimal" value={groupThousands(amount)} onChange={(e) => setAmount(parseMoneyInput(e.target.value))} disabled={!canEditAmount} />
          </Field>
          <Field label="Предоплата, %" htmlFor="mp-percent" className="mb-3 sm:mb-0">
            <Input id="mp-percent" inputMode="decimal" value={percentValue} onChange={(e) => setPercentValue(e.target.value.replace(",", "."))} disabled={!canEditAmount} />
          </Field>
          {canEditAmount ? (
            <Button type="submit" variant="secondary" loading={pending}>
              Сохранить
            </Button>
          ) : null}
        </form>
        {!canEditAmount && deal.hasPrepayment ? <p className="-mt-2 text-xs text-subtle">После предоплаты сумму и процент меняет только руководитель.</p> : null}

        {canEditOffer || deal.offerAmount ? (
          <form
            className="grid gap-x-4 sm:grid-cols-[1fr_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              startTransition(async () => {
                const r = await updateDealAction({ dealId: deal.id, version: deal.version, offerAmount: offer });
                if (!r.ok) toast.show(r.fieldErrors?.offerAmount?.[0] ?? r.message, "error");
                else {
                  toast.show("Сумма КП сохранена", "success");
                  router.refresh();
                }
              });
            }}
          >
            <Field label="Сумма коммерческого предложения, ₸" htmlFor="mp-offer" className="mb-3 sm:mb-0">
              <Input id="mp-offer" inputMode="decimal" value={groupThousands(offer)} onChange={(e) => setOffer(parseMoneyInput(e.target.value))} disabled={!canEditOffer} placeholder="Вписывается при переносе в «Коммерческое отправлено»" />
            </Field>
            {canEditOffer ? (
              <Button type="submit" variant="secondary" loading={pending} disabled={!offer || offer === (deal.offerAmount ?? "").replace(/\.00$/, "")}>
                Сохранить
              </Button>
            ) : null}
          </form>
        ) : null}

        <div className="grid gap-2 sm:grid-cols-3">
          <Tile label={`Предоплата ${deal.prepaymentPercent.replace(/\.00$/, "")}%`} value={required ? formatMoney(required) : "—"} />
          <Tile label="Получено" value={formatMoney(deal.netPaid) || "0 ₸"} tone={prepaymentDone ? "success" : deal.hasPrepayment ? "warning" : undefined} />
          <Tile label="Осталось" value={remaining ? formatMoney(remaining) : "—"} />
        </div>

        {missing ? (
          <p role="alert" className="rounded-md border border-warning/40 bg-warning-soft px-4 py-3 text-sm">
            <span className="font-semibold text-warning">
              ⚠ Нет чека {missing === 1 ? "к оплате" : `к ${missing} оплатам`}.
            </span>{" "}
            Нажмите «Прикрепить чек» у оплаты и выберите фото или файл чека — по нему потом видно, что клиент действительно заплатил.
          </p>
        ) : null}

        {payments.length ? (
          <ul className="divide-y divide-rule rounded-md border border-rule">
            {payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
                <span className="w-24 text-muted">{formatDateRu(p.paidOn)}</span>
                <span className="font-semibold">{KIND_LABEL[p.kind]}</span>
                <span className="text-muted">{METHOD_LABEL[p.method]}</span>
                {p.reversed ? <Badge tone="danger">Сторнирована</Badge> : null}
                {missingReceipt(p) ? <Badge tone="warning">Нет чека</Badge> : null}
                {p.receiptIds.length ? (
                  <button
                    type="button"
                    onClick={() => setPreviewAt(receipts.findIndex((f) => f.id === p.receiptIds[0]))}
                    className="text-sm font-semibold text-accent hover:underline"
                  >
                    🧾 {p.receiptIds.length > 1 ? `Чеки (${p.receiptIds.length})` : "Чек"}
                  </button>
                ) : null}
                {canAttach && p.kind !== "reversal" && !p.reversed ? (
                  <label
                    className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-pill border px-2.5 py-1 text-xs font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/40 ${missingReceipt(p) ? "border-accent bg-accent-soft text-accent" : "border-rule text-muted hover:text-ink"}`}
                  >
                    {attaching === p.id ? "Загружаю…" : p.receiptIds.length ? "+ ещё чек" : "🧾 Прикрепить чек"}
                    <input
                      type="file"
                      accept={RECEIPT_ACCEPT}
                      className="sr-only"
                      disabled={attaching !== null}
                      onChange={(e) => {
                        attach(p.id, e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </label>
                ) : null}
                <span className={`ml-auto font-semibold ${p.amount.startsWith("-") ? "text-danger" : ""}`}>{formatMoney(p.amount)}</span>
                {canReverse && p.kind !== "reversal" && !p.reversed ? (
                  <Button size="sm" variant="ghost" onClick={() => setReverseId(p.id)}>
                    Сторно
                  </Button>
                ) : null}
                {p.comment ? <span className="w-full text-xs text-subtle">{p.comment}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-subtle">Оплат пока нет. Первая предоплата запускает срок замера. Чек прикрепляется прямо в окне «Внести оплату».</p>
        )}
      </div>

      <PaymentDialog
        key={payOpen ? "open" : "closed"}
        open={payOpen}
        onClose={() => setPayOpen(false)}
        dealId={deal.id}
        suggested={!deal.hasPrepayment && required ? required : null}
        hasPrepayment={deal.hasPrepayment}
      />
      <ReverseDialog key={reverseId ?? "none"} paymentId={reverseId} onClose={() => setReverseId(null)} />
      {previewAt !== null && previewAt >= 0 && receipts[previewAt] ? (
        <FilePreview files={receipts} index={previewAt} onIndex={setPreviewAt} onClose={() => setPreviewAt(null)} title={(f) => f.note ?? f.filename ?? "Чек"} />
      ) : null}
    </Card>
  );
}

function PaymentDialog({
  open,
  onClose,
  dealId,
  suggested,
  hasPrepayment,
}: {
  open: boolean;
  onClose: () => void;
  dealId: string;
  suggested: string | null;
  hasPrepayment: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  // ключ повтора создаётся на каждое открытие формы: двойное нажатие не создаст два платежа
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState(suggested ? suggested.replace(/\.00$/, "") : "");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [receipt, setReceipt] = useState<File | null>(null);

  return (
    <Dialog open={open} onClose={onClose} title="Внести оплату">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setErrors({});
          startTransition(async () => {
            const r = await recordPaymentAction({
              dealId,
              kind: String(f.get("kind")),
              amount,
              method: String(f.get("method")),
              paidOn: String(f.get("paidOn")),
              comment: String(f.get("comment") ?? "") || undefined,
              idempotencyKey,
            });
            if (!r.ok) {
              setErrors(r.fieldErrors ?? {});
              toast.show(r.message, "error");
              return;
            }
            // чек — сразу к этой оплате; не загрузился — оплата остаётся с предупреждением «Нет чека»
            let receiptError: string | null = null;
            if (receipt) {
              try {
                await uploadDealFile(dealId, receipt, { kind: "receipt", paymentId: r.data.paymentId });
              } catch (err) {
                receiptError = err instanceof Error ? err.message : "Не удалось прикрепить чек.";
              }
            }
            toast.show(r.data.measurementCreated ? "Оплата внесена. Срок замера запущен — назначьте замерщика." : "Оплата внесена", "success");
            if (receiptError) toast.show(`Чек не прикрепился: ${receiptError} Прикрепите его в списке оплат.`, "error");
            else if (!receipt) toast.show("Не забудьте прикрепить чек к оплате.", "error");
            onClose();
            router.refresh();
          });
        }}
      >
        <Field label="Вид" htmlFor="pd-kind">
          <Select id="pd-kind" name="kind" defaultValue={hasPrepayment ? "balance" : "prepayment"}>
            <option value="prepayment">Предоплата</option>
            <option value="balance">Доплата</option>
          </Select>
        </Field>
        <Field label="Сумма, ₸" htmlFor="pd-amount" error={errors.amount?.[0]}>
          <Input id="pd-amount" inputMode="decimal" value={groupThousands(amount)} onChange={(e) => setAmount(parseMoneyInput(e.target.value))} required autoFocus />
        </Field>
        <div className="grid gap-x-3 sm:grid-cols-2">
          <Field label="Способ" htmlFor="pd-method">
            <Select id="pd-method" name="method" defaultValue="kaspi">
              {Object.entries(METHOD_LABEL).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Дата оплаты" htmlFor="pd-date" error={errors.paidOn?.[0]}>
            <Input id="pd-date" name="paidOn" type="date" defaultValue={bizToday()} max={bizToday()} required />
          </Field>
        </div>
        <Field label="Чек об оплате — фото или файл" htmlFor="pd-receipt">
          <input
            id="pd-receipt"
            type="file"
            accept={RECEIPT_ACCEPT}
            onChange={(e) => setReceipt(e.target.files?.[0] ?? null)}
            className="block w-full text-sm file:mr-3 file:rounded-pill file:border file:border-rule file:bg-raised file:px-3 file:py-1.5 file:text-sm file:font-semibold"
          />
          <span className="mt-1 block text-xs text-subtle">Обязательно: пока чека нет, у оплаты горит предупреждение «Нет чека».</span>
        </Field>
        <Field label="Комментарий" htmlFor="pd-comment">
          <Textarea id="pd-comment" name="comment" maxLength={500} rows={2} />
        </Field>
        <p className="mb-4 text-xs text-subtle">Оплату нельзя изменить или удалить. Ошибку исправляет записью «сторно» руководитель или сотрудник, которому он дал это право.</p>
        <Button type="submit" className="w-full" loading={pending}>
          Внести
        </Button>
      </form>
    </Dialog>
  );
}

function ReverseDialog({ paymentId, onClose }: { paymentId: string | null; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [reason, setReason] = useState("");
  const [idempotencyKey] = useState(() => crypto.randomUUID());

  return (
    <Dialog open={paymentId !== null} onClose={onClose} title="Сторно оплаты">
      <p className="mb-4 text-sm text-muted">Будет добавлена запись с обратной суммой. Исходная оплата останется в истории.</p>
      <Field label="Причина" htmlFor="rv-reason">
        <Textarea id="rv-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} required />
      </Field>
      <Button
        variant="danger"
        className="w-full"
        loading={pending}
        disabled={reason.trim().length < 5}
        onClick={() =>
          startTransition(async () => {
            if (!paymentId) return;
            const r = await reversePaymentAction({ paymentId, reason, idempotencyKey });
            if (!r.ok) {
              toast.show(r.message, "error");
              return;
            }
            toast.show("Сторно записано", "success");
            onClose();
            router.refresh();
          })
        }
      >
        Сторнировать
      </Button>
    </Dialog>
  );
}
