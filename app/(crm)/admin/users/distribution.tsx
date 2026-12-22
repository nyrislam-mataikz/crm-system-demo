"use client";

import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { setSharedPoolAction } from "./actions";

/** Раздача общих сделок: закончить (оставшиеся остаются у текущих ответственных) или вернуть. */
export function SharedPoolButton({ open, left }: { open: boolean; left: number }) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  function set(next: boolean) {
    const msg = next
      ? "Вернуть раздачу? Сделки, которые никто не взял, снова станут видны всем менеджерам."
      : `Закончить раздачу? Оставшиеся общие сделки (${left}) останутся у текущих ответственных и пропадут у остальных менеджеров.`;
    if (!window.confirm(msg)) return;
    startTransition(async () => {
      const r = await setSharedPoolAction({ open: next });
      if (!r.ok) toast.show(r.message, "error");
      else toast.show(next ? "Раздача снова идёт" : "Раздача закончена", "success");
    });
  }
  return (
    <Button size="sm" variant="secondary" loading={pending} onClick={() => set(!open)}>
      {open ? "Закончить раздачу" : "Вернуть раздачу"}
    </Button>
  );
}
