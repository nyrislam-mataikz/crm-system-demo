"use client";

import { useTransition } from "react";
import { setShiftAction } from "@/app/(crm)/shift-actions";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { shortTime } from "@/lib/domain/shift";

/**
 * Смена сотрудника в «Команде»: на смене ли, с какого времени, опоздал ли. Руководитель может начать или закончить смену
 * за сотрудника (например, ушёл домой и забыл закончить) — опоздание при этом считается по времени нажатия.
 */
export function ShiftControl({ userId, onShift, since, late }: { userId: string; onShift: boolean; since: string | null; late: boolean }) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  function set(on: boolean) {
    if (!window.confirm(on ? "Начать смену за сотрудника? Новые заявки начнут приходить ему по кругу." : "Закончить смену сотрудника? Новые заявки перестанут к нему приходить.")) return;
    startTransition(async () => {
      const r = await setShiftAction({ userId, on });
      if (!r.ok) toast.show(r.message, "error");
    });
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      {onShift ? (
        <Badge tone={late ? "warning" : "success"}>
          На смене с {shortTime(since ?? "")}
          {late ? " · опоздал" : ""}
        </Badge>
      ) : since ? (
        <Badge>Смену закончил{late ? " · опоздал" : ""}</Badge>
      ) : (
        <Badge>Не на смене</Badge>
      )}
      <button type="button" disabled={pending} onClick={() => set(!onShift)} className="text-xs text-muted underline-offset-2 hover:text-ink hover:underline disabled:opacity-60">
        {onShift ? "закончить" : "начать"}
      </button>
    </span>
  );
}
