"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createDealAction } from "@/app/(crm)/deals/actions";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/field";
import { PhoneInput } from "@/components/ui/phone-input";
import { groupThousands, parseMoneyInput } from "@/lib/domain/money";

const SOURCES: [string, string][] = [
  ["phone", "Звонок"],
  ["whatsapp", "WhatsApp"],
  ["instagram", "Instagram"],
  ["website", "Сайт"],
  ["walk_in", "Пришёл в офис"],
  ["referral", "По рекомендации"],
  ["manual", "Другое / вручную"],
];

/** showAmount=false — цех: цены не видит и не вписывает (сумму позже впишет менеджер продаж). */
export function NewDealDialog({ showAmount = true }: { showAmount?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <>
      <Button onClick={() => setOpen(true)}>Новая сделка</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Новая сделка">
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            setErrors({});
            setMessage(null);
            startTransition(async () => {
              const r = await createDealAction({
                contactName: String(f.get("contactName") ?? "") || undefined,
                contactPhone: String(f.get("contactPhone") ?? "") || undefined,
                title: String(f.get("title") ?? "") || undefined,
                amount: (showAmount && amount) || undefined,
                city: String(f.get("city") ?? "") || undefined,
                address: String(f.get("address") ?? "") || undefined,
                source: String(f.get("source") ?? "manual"),
              });
              if (!r.ok) {
                setErrors(r.fieldErrors ?? {});
                if (!r.fieldErrors) setMessage(r.message);
                return;
              }
              setOpen(false);
              router.push(`/deals/${r.data.number}`);
            });
          }}
        >
          <Field label="Имя клиента" htmlFor="nd-name" error={errors.contactName?.[0]}>
            <Input id="nd-name" name="contactName" maxLength={120} autoComplete="off" />
          </Field>
          <Field label="Телефон" htmlFor="nd-phone" error={errors.contactPhone?.[0]} hint="Если клиент уже есть — сделка привяжется к нему">
            <PhoneInput id="nd-phone" name="contactPhone" invalid={Boolean(errors.contactPhone?.[0])} />
          </Field>
          <Field label="Что заказывает" htmlFor="nd-title" error={errors.title?.[0]}>
            <Input id="nd-title" name="title" maxLength={160} placeholder="Например: скрытые двери, 3 шт" />
          </Field>
          {showAmount ? (
            <Field label="Сумма заказа, ₸" htmlFor="nd-amount" error={errors.amount?.[0]}>
              <Input id="nd-amount" inputMode="decimal" value={groupThousands(amount)} onChange={(e) => setAmount(parseMoneyInput(e.target.value))} />
            </Field>
          ) : null}
          <div className="grid gap-x-3 sm:grid-cols-2">
            <Field label="Город" htmlFor="nd-city" error={errors.city?.[0]}>
              <Input id="nd-city" name="city" maxLength={80} />
            </Field>
            <Field label="Источник" htmlFor="nd-source">
              <Select id="nd-source" name="source" defaultValue="phone">
                {SOURCES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Адрес объекта" htmlFor="nd-address" error={errors.address?.[0]}>
            <Input id="nd-address" name="address" maxLength={500} />
          </Field>
          {message ? (
            <p className="mb-4 rounded-sm bg-danger-soft px-3.5 py-2.5 text-sm text-danger" role="alert">
              {message}
            </p>
          ) : null}
          <Button type="submit" className="w-full" loading={pending}>
            Создать сделку
          </Button>
        </form>
      </Dialog>
    </>
  );
}
