"use client";

import { useTransition } from "react";
import { startCallAction } from "@/app/(crm)/calls/actions";
import { Icon } from "@/components/shell/icons";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { useSoftphone } from "./softphone-store";

/**
 * «Позвонить»: если звонилка CRM подключена — звонок сразу из браузера; иначе обратный звонок Sipuni (сначала звонит
 * телефон менеджера, затем АТС набирает клиента). CRM записывает звонок в сделку в обоих случаях.
 */
export function CallButton({ phone, dealId, className, label }: { phone: string; dealId?: string | null; className?: string; label?: string }) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const softphone = useSoftphone();
  return (
    <button
      type="button"
      disabled={pending}
      title={softphone.dial ? "Позвонить из CRM" : "Позвонить через Sipuni"}
      aria-label={label ?? (softphone.dial ? "Позвонить из CRM" : "Позвонить через Sipuni")}
      onClick={() =>
        softphone.dial
          ? softphone.dial(phone, dealId)
          : startTransition(async () => {
              const r = await startCallAction({ phone, dealId: dealId ?? null });
              if (!r.ok) toast.show(r.message, "error");
              else toast.show(r.data.message, "success");
            })
      }
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-pill text-accent transition-colors hover:bg-accent-soft disabled:opacity-60",
        label ? "h-8 px-3 text-sm font-semibold" : "size-8",
        className,
      )}
    >
      {pending ? <Spinner className="size-4" /> : <Icon name="phone" className="size-4" />}
      {label ? <span>{label}</span> : null}
    </button>
  );
}
