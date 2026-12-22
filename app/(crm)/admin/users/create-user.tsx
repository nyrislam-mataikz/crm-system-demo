"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/field";
import { PhoneInput } from "@/components/ui/phone-input";
import { createUserAction } from "./actions";
import { TempPassword } from "./temp-password";

type Result = Awaited<ReturnType<typeof createUserAction>>;

export function CreateUser() {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [pending, startTransition] = useTransition();

  const fieldErrors = result && !result.ok ? (result.fieldErrors ?? {}) : {};

  function close() {
    setOpen(false);
    setResult(null);
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>Добавить сотрудника</Button>
      <Dialog open={open} onClose={close} title="Новый сотрудник">
        {result?.ok ? (
          <div className="space-y-4">
            <TempPassword email={result.data.email} password={result.data.tempPassword} />
            <Button className="w-full" variant="secondary" onClick={close}>
              Готово
            </Button>
          </div>
        ) : (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              startTransition(async () => {
                setResult(
                  await createUserAction({
                    email: String(f.get("email") ?? ""),
                    fullName: String(f.get("fullName") ?? ""),
                    role: String(f.get("role") ?? ""),
                    phone: String(f.get("phone") ?? "") || undefined,
                  }),
                );
              });
            }}
          >
            <Field label="Имя и фамилия" htmlFor="fullName" error={fieldErrors.fullName?.[0]}>
              <Input id="fullName" name="fullName" required maxLength={120} autoComplete="off" />
            </Field>
            <Field label="Почта для входа" htmlFor="new-email" error={fieldErrors.email?.[0]}>
              <Input id="new-email" name="email" type="email" required maxLength={254} autoComplete="off" />
            </Field>
            <Field label="Роль" htmlFor="role" error={fieldErrors.role?.[0]}>
              <Select id="role" name="role" defaultValue="manager">
                <option value="manager">Менеджер</option>
                <option value="measurer">Замерщик</option>
                <option value="admin">Руководитель</option>
              </Select>
            </Field>
            <Field label="Телефон (необязательно)" htmlFor="phone" error={fieldErrors.phone?.[0]}>
              <PhoneInput id="phone" name="phone" invalid={Boolean(fieldErrors.phone?.[0])} />
            </Field>
            {result && !result.ok && result.error !== "invalid" ? (
              <p className="mb-4 rounded-sm bg-danger-soft px-3.5 py-2.5 text-sm text-danger" role="alert">
                {result.message}
              </p>
            ) : null}
            <Button type="submit" className="w-full" loading={pending}>
              Создать и получить временный пароль
            </Button>
          </form>
        )}
      </Dialog>
    </>
  );
}
