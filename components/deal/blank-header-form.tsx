"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { updateDealAction } from "@/app/(crm)/deals/actions";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatDealNumber } from "@/lib/domain/deal-number";
import { TERM_PRESETS } from "@/lib/domain/measurement-form";
import { ORDER_SUMMARY_MAX } from "@/lib/domain/order-summary";
import { formatPhone } from "@/lib/domain/phone";

/**
 * Шапка бланка замера — те же 8 полей, что на бумажном бланке, и комментарий (примечание) по заказу.
 * Номер CRM, имя и телефон берутся из сделки и контакта; дату ставит замер.
 */
export function BlankHeaderForm({
  deal,
  editable,
}: {
  deal: {
    id: string;
    number: number;
    version: number;
    contactName: string;
    contactPhone: string | null;
    city: string | null;
    address: string | null;
    doorsCount: number | null;
    productionTermDays: number | null;
    installationRequired: boolean | null;
    comment: string | null;
    measurementDate: string | null;
    orderSummary: string | null;
  };
  editable: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [installation, setInstallation] = useState<boolean | null>(deal.installationRequired);
  const [term, setTerm] = useState(deal.productionTermDays ? String(deal.productionTermDays) : "");
  const [errors, setErrors] = useState<Record<string, string[]>>({});

  const missing = [
    !deal.address && "адрес",
    !deal.doorsCount && "кол-во дверей",
    !deal.productionTermDays && "срок изготовления",
    deal.installationRequired === null && "установка",
  ].filter(Boolean) as string[];

  return (
    <Card>
      <CardHeader
        eyebrow="Бланк замера"
        title="Шапка бланка"
        actions={missing.length ? <span className="text-xs font-semibold text-warning">Не заполнено: {missing.join(", ")}</span> : null}
      />
      <form
        className="p-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setErrors({});
          startTransition(async () => {
            const r = await updateDealAction({
              dealId: deal.id,
              version: deal.version,
              city: String(f.get("city") ?? ""),
              address: String(f.get("address") ?? ""),
              doorsCount: String(f.get("doorsCount") ?? ""),
              productionTermDays: term,
              installationRequired: installation,
              comment: String(f.get("comment") ?? ""),
              orderSummary: String(f.get("orderSummary") ?? ""),
            });
            if (!r.ok) {
              setErrors(r.fieldErrors ?? {});
              toast.show(r.message, "error");
              return;
            }
            toast.show("Сохранено", "success");
            router.refresh();
          });
        }}
      >
        <dl className="mb-4 grid gap-3 sm:grid-cols-3">
          <div>
            <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Номер CRM</dt>
            <dd className="mt-1 font-semibold">{formatDealNumber(deal.number)}</dd>
          </div>
          <div>
            <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Имя</dt>
            <dd className="mt-1 font-semibold">{deal.contactName || "—"}</dd>
          </div>
          <div>
            <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Телефон</dt>
            <dd className="mt-1 font-semibold">{deal.contactPhone ? formatPhone(deal.contactPhone) : "—"}</dd>
          </div>
          <div>
            <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Дата замера</dt>
            <dd className="mt-1 font-semibold">{deal.measurementDate ?? "назначится с замером"}</dd>
          </div>
        </dl>

        <fieldset disabled={!editable || pending} className="grid gap-x-4 sm:grid-cols-2">
          <Field
            label="Что заказал клиент"
            htmlFor="bh-order"
            error={errors.orderSummary?.[0]}
            hint="Коротко — это видно на карточке сделки в цехе. Пусто — цех увидит сводку по бланку замера."
            className="sm:col-span-2"
          >
            <Input id="bh-order" name="orderSummary" defaultValue={deal.orderSummary ?? ""} maxLength={ORDER_SUMMARY_MAX} placeholder="Например: двери из шпона, 6 шт" />
          </Field>
          <Field label="Город" htmlFor="bh-city" error={errors.city?.[0]}>
            <Input id="bh-city" name="city" defaultValue={deal.city ?? ""} maxLength={80} />
          </Field>
          <Field label="Кол-во дверей" htmlFor="bh-doors" error={errors.doorsCount?.[0]}>
            <Input id="bh-doors" name="doorsCount" type="number" inputMode="numeric" min={1} max={500} defaultValue={deal.doorsCount ?? ""} />
          </Field>
          <Field label="Адрес объекта" htmlFor="bh-address" error={errors.address?.[0]} className="sm:col-span-2">
            <Input id="bh-address" name="address" defaultValue={deal.address ?? ""} maxLength={500} placeholder="Улица, дом, квартира, подъезд, этаж" />
          </Field>
          <Field label="Срок изготовления, дней" htmlFor="bh-term" error={errors.productionTermDays?.[0]}>
            <Input id="bh-term" type="number" inputMode="numeric" min={1} max={365} value={term} onChange={(e) => setTerm(e.target.value)} />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {TERM_PRESETS.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setTerm(String(d))}
                  className={cn("rounded-pill border px-3 py-1 text-xs font-semibold", term === String(d) ? "border-accent bg-accent-soft text-accent" : "border-rule text-muted hover:bg-sunken")}
                >
                  {d} дн.
                </button>
              ))}
            </div>
          </Field>
          <div className="mb-4">
            <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Установка</span>
            <div role="radiogroup" aria-label="Установка" className="inline-flex rounded-pill border border-rule p-0.5">
              {(
                [
                  [true, "Есть"],
                  [false, "Нет"],
                  [null, "Не решено"],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={label}
                  type="button"
                  role="radio"
                  aria-checked={installation === v}
                  onClick={() => setInstallation(v)}
                  className={cn("rounded-pill px-4 py-1.5 text-sm font-semibold", installation === v ? "bg-inverse text-ink-inverse" : "text-muted hover:text-ink")}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <Field label="Комментарий (примечание)" htmlFor="bh-comment" error={errors.comment?.[0]} className="sm:col-span-2">
            <Textarea
              id="bh-comment"
              name="comment"
              defaultValue={deal.comment ?? ""}
              maxLength={2000}
              rows={3}
              placeholder="Что важно знать по заказу: пожелания клиента, подъезд, этаж, когда удобно приехать"
            />
          </Field>
        </fieldset>
        {editable ? (
          <Button type="submit" loading={pending}>
            Сохранить шапку
          </Button>
        ) : null}
      </form>
    </Card>
  );
}
