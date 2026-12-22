"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

/** Временный пароль показывается один раз: руководитель передаёт его сотруднику лично. */
export function TempPassword({ email, password }: { email?: string; password: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-md border border-warning/40 bg-warning-soft p-4">
      <p className="mb-2 text-sm font-semibold text-warning">Временный пароль — показывается один раз</p>
      {email ? <p className="mb-1 text-sm text-muted">Почта: {email}</p> : null}
      <div className="flex items-center gap-2">
        <code className="flex-1 rounded-xs bg-raised px-3 py-2 font-mono text-base tracking-wider">{password}</code>
        <Button
          variant="secondary"
          size="sm"
          onClick={async () => {
            await navigator.clipboard.writeText(password);
            setCopied(true);
          }}
        >
          {copied ? "Скопировано" : "Копировать"}
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted">Передайте лично. При первом входе сотрудник придумает свой пароль.</p>
    </div>
  );
}
