"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { CodeForm } from "../code-form";
import { confirmTotpEnrollAction, startTotpEnrollAction, type EnrollResult } from "../mfa-actions";

export function MfaSetup() {
  const [enroll, setEnroll] = useState<EnrollResult | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [pending, startTransition] = useTransition();

  if (!enroll || !enroll.ok) {
    return (
      <div>
        {enroll && !enroll.ok ? (
          <p className="mb-4 rounded-sm bg-danger-soft px-3.5 py-2.5 text-sm text-danger" role="alert">
            {enroll.message}
          </p>
        ) : null}
        <Button className="w-full" loading={pending} onClick={() => startTransition(async () => setEnroll(await startTotpEnrollAction()))}>
          Подключить приложение
        </Button>
      </div>
    );
  }

  return (
    <div>
      <ol className="mb-5 list-decimal space-y-1 pl-5 text-sm text-muted">
        <li>Откройте приложение-аутентификатор и отсканируйте QR-код.</li>
        <li>Введите 6-значный код, который появится в приложении.</li>
      </ol>
      <div className="mb-4 flex justify-center rounded-md border border-rule bg-white p-4">
        {/* QR приходит с сервера Supabase как SVG data-URI; next/image для data-URI не нужен */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={enroll.qrSrc} alt="QR-код для приложения-аутентификатора" width={180} height={180} />
      </div>
      <div className="mb-5 text-center">
        {showSecret ? (
          <code className="break-all rounded-xs bg-sunken px-2 py-1 text-sm">{enroll.secret}</code>
        ) : (
          <button type="button" className="text-sm text-accent underline-offset-4 hover:underline" onClick={() => setShowSecret(true)}>
            Не получается отсканировать? Показать ключ
          </button>
        )}
      </div>
      <CodeForm action={confirmTotpEnrollAction} factorId={enroll.factorId} submitLabel="Подтвердить и войти" />
    </div>
  );
}
