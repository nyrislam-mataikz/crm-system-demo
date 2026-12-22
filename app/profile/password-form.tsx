"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { changePasswordAction, type PasswordState } from "./actions";

export function PasswordForm({ forced = false }: { forced?: boolean }) {
  const [state, action, pending] = useActionState<PasswordState, FormData>(changePasswordAction, {});
  const fe = state.fieldErrors ?? {};
  return (
    <form action={action} noValidate className="max-w-sm">
      <Field label={forced ? "Временный пароль" : "Текущий пароль"} htmlFor="current" error={fe.current}>
        <Input id="current" name="current" type="password" autoComplete="current-password" required maxLength={72} aria-invalid={!!fe.current} />
      </Field>
      <Field label="Новый пароль" htmlFor="next" error={fe.next} hint="Не меньше 10 символов, буквы и цифры">
        <Input id="next" name="next" type="password" autoComplete="new-password" required minLength={10} maxLength={72} aria-invalid={!!fe.next} />
      </Field>
      <Field label="Повторите новый пароль" htmlFor="confirm" error={fe.confirm}>
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required maxLength={72} aria-invalid={!!fe.confirm} />
      </Field>
      {state.error ? (
        <p className="mb-4 rounded-sm bg-danger-soft px-3.5 py-2.5 text-sm text-danger" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.done ? (
        <p className="mb-4 rounded-sm bg-success-soft px-3.5 py-2.5 text-sm text-success" role="status">
          Пароль изменён. На других устройствах нужно войти заново.
        </p>
      ) : null}
      <Button type="submit" loading={pending}>
        Сменить пароль
      </Button>
    </form>
  );
}
