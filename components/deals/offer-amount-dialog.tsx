"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { groupThousands, normalizeMoney, parseMoneyInput } from "@/lib/domain/money";

/** Сумма для поля ввода: «1250000.00» → «1250000». */
export function offerInputValue(amount: string | null | undefined): string {
  return amount ? amount.replace(/\.00$/, "") : "";
}

/**
 * Перенос в «Коммерческое отправлено» требует суммы КП (так же, как отказ — причины): сумма видна на карточке доски.
 * Без суммы база этап не поставит — окно лишь спрашивает её заранее. initial — уже известная сумма (прошлая или из КП).
 */
export function OfferAmountDialog({
  open,
  initial,
  hint,
  pending,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  initial: string | null;
  /** подсказка под полем — например, откуда взята сумма */
  hint?: string;
  pending?: boolean;
  onCancel: () => void;
  onConfirm: (amount: string) => void;
}) {
  // при каждом открытии поле заполняется заново из initial (прошлая сумма или сумма КП)
  const [value, setValue] = useState(offerInputValue(initial));
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setValue(offerInputValue(initial));
  }
  const normalized = value ? normalizeMoney(value) : null;
  const valid = normalized !== null && !normalized.startsWith("-") && normalized !== "0.00";

  return (
    <Dialog open={open} onClose={onCancel} title="Сумма коммерческого предложения">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && normalized) onConfirm(normalized);
        }}
      >
        <p className="mb-4 text-sm text-muted">Сколько стоит предложение, которое вы отправили клиенту? Сумма будет видна на карточке сделки.</p>
        <Field label="Сумма КП, ₸" htmlFor="offer-amount" hint={hint}>
          <Input
            id="offer-amount"
            inputMode="decimal"
            autoComplete="off"
            autoFocus
            required
            placeholder="Например: 1 250 000"
            value={groupThousands(value)}
            onChange={(e) => setValue(parseMoneyInput(e.target.value))}
          />
        </Field>
        <div className="flex gap-2">
          <Button type="button" variant="secondary" className="flex-1" onClick={onCancel}>
            Отмена
          </Button>
          <Button type="submit" className="flex-1" disabled={!valid} loading={pending}>
            Перенести
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
