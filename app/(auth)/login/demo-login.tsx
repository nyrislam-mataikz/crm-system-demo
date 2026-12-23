"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { demoAccessAction, demoLoginAction, type DemoLoginState } from "./demo-actions";

export type DemoStaff = { id: string; name: string; group: string; hint: string };

/** DEMO CRM: вход без пароля — нажать на сотрудника. */
export function DemoLogin({ staff, next }: { staff: DemoStaff[]; next?: string }) {
  const [state, action, pending] = useActionState<DemoLoginState, FormData>(demoLoginAction, {});
  const groups = [...new Set(staff.map((s) => s.group))];
  return (
    <form action={action}>
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <p className="mb-5 text-sm text-muted">Пароль не нужен — выберите, кем войти.</p>
      {state.error ? (
        <p className="mb-4 rounded-sm bg-danger-soft px-3.5 py-2.5 text-sm text-danger" role="alert">
          {state.error}
        </p>
      ) : null}
      <div className="space-y-5">
        {groups.map((g) => (
          <div key={g}>
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">{g}</div>
            <div className="space-y-2">
              {staff
                .filter((s) => s.group === g)
                .map((s) => (
                  <button
                    key={s.id}
                    type="submit"
                    name="userId"
                    value={s.id}
                    disabled={pending}
                    className="flex w-full items-center justify-between gap-3 rounded-md border border-rule bg-raised px-4 py-3 text-left transition-colors hover:border-accent hover:bg-accent-soft disabled:opacity-60"
                  >
                    <span className="font-medium">{s.name}</span>
                    <span className="text-xs text-subtle">{s.hint}</span>
                  </button>
                ))}
            </div>
          </div>
        ))}
      </div>
    </form>
  );
}

/** DEMO CRM: общий код доступа — его присылают вместе со ссылкой на демо. */
export function DemoAccessForm({ next }: { next?: string }) {
  const [state, action, pending] = useActionState<DemoLoginState, FormData>(demoAccessAction, {});
  return (
    <form action={action} noValidate>
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <p className="mb-5 text-sm text-muted">Это демо-версия. Введите код доступа, который вам прислали вместе со ссылкой.</p>
      <Field label="Код доступа" htmlFor="code">
        <Input id="code" name="code" autoComplete="off" autoCapitalize="characters" spellCheck={false} required autoFocus maxLength={64} />
      </Field>
      {state.error ? (
        <p className="mb-4 rounded-sm bg-danger-soft px-3.5 py-2.5 text-sm text-danger" role="alert">
          {state.error}
        </p>
      ) : null}
      <Button type="submit" className="w-full" loading={pending}>
        Продолжить
      </Button>
    </form>
  );
}
