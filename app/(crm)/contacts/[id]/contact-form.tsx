"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { PhoneInput } from "@/components/ui/phone-input";
import { useToast } from "@/components/ui/toast";
import { updateContactAction } from "../actions";

export function ContactForm({
  contact,
}: {
  contact: { id: string; version: number; fullName: string; phone: string | null; city: string | null; address: string | null; companyName: string | null; email: string | null; note: string | null };
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});

  return (
    <form
      noValidate
      className="grid gap-x-4 p-5 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        setErrors({});
        startTransition(async () => {
          const r = await updateContactAction({
            contactId: contact.id,
            version: contact.version,
            fullName: String(f.get("fullName") ?? ""),
            phone: String(f.get("phone") ?? ""),
            city: String(f.get("city") ?? ""),
            address: String(f.get("address") ?? ""),
            companyName: String(f.get("companyName") ?? ""),
            email: String(f.get("email") ?? ""),
            note: String(f.get("note") ?? ""),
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
      <Field label="Имя" htmlFor="cf-name" error={errors.fullName?.[0]}>
        <Input id="cf-name" name="fullName" defaultValue={contact.fullName} maxLength={120} />
      </Field>
      <Field label="Телефон" htmlFor="cf-phone" error={errors.phone?.[0]}>
        <PhoneInput id="cf-phone" name="phone" defaultValue={contact.phone} invalid={Boolean(errors.phone?.[0])} />
      </Field>
      <Field label="Город" htmlFor="cf-city" error={errors.city?.[0]}>
        <Input id="cf-city" name="city" defaultValue={contact.city ?? ""} maxLength={80} />
      </Field>
      <Field label="Компания" htmlFor="cf-company" error={errors.companyName?.[0]}>
        <Input id="cf-company" name="companyName" defaultValue={contact.companyName ?? ""} maxLength={160} />
      </Field>
      <Field label="Адрес" htmlFor="cf-address" error={errors.address?.[0]} className="sm:col-span-2">
        <Input id="cf-address" name="address" defaultValue={contact.address ?? ""} maxLength={500} />
      </Field>
      <Field label="Почта" htmlFor="cf-email" error={errors.email?.[0]}>
        <Input id="cf-email" name="email" type="email" defaultValue={contact.email ?? ""} maxLength={254} />
      </Field>
      <Field label="Заметка о клиенте" htmlFor="cf-note" error={errors.note?.[0]} className="sm:col-span-2">
        <Textarea id="cf-note" name="note" defaultValue={contact.note ?? ""} maxLength={2000} rows={3} />
      </Field>
      <div className="sm:col-span-2">
        <Button type="submit" loading={pending}>
          Сохранить
        </Button>
      </div>
    </form>
  );
}
