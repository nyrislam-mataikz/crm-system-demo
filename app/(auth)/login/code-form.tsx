"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import type { VerifyState } from "./mfa-actions";

export function CodeForm({
  action,
  factorId,
  submitLabel = "Подтвердить",
}: {
  action: (prev: VerifyState, formData: FormData) => Promise<VerifyState>;
  factorId?: string;
  submitLabel?: string;
}) {
  const [state, formAction, pending] = useActionState<VerifyState, FormData>(action, {});
  return (
    <form action={formAction} noValidate>
      {factorId ? <input type="hidden" name="factorId" value={factorId} /> : null}
      <Field label="Код из приложения" htmlFor="code" hint="6 цифр, обновляются каждые 30 секунд">
        <Input
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          required
          autoFocus
          className="text-center text-xl tracking-[0.4em]"
        />
      </Field>
      {state.error ? (
        <p className="mb-4 rounded-sm bg-danger-soft px-3.5 py-2.5 text-sm text-danger" role="alert">
          {state.error}
        </p>
      ) : null}
      <Button type="submit" className="w-full" loading={pending}>
        {submitLabel}
      </Button>
    </form>
  );
}
