import { fromTiyn, toTiyn } from "./money";

// Дополнительные заказы сделки: к дверям клиент докупает лестницу, мебель, перегородку.
// Сумма доп. заказов не входит в сумму сделки — предоплата считается от основной суммы, доп. заказы идут отдельным итогом.

export const EXTRA_KINDS = ["stairs", "furniture", "partition", "other"] as const;
export type ExtraKind = (typeof EXTRA_KINDS)[number];
export const EXTRA_KIND_LABEL: Record<ExtraKind, string> = { stairs: "Лестница", furniture: "Мебель", partition: "Перегородка", other: "Другое" };
export const EXTRA_DESCRIPTION_MAX = 1000;

export type ExtraOrderDTO = {
  id: string;
  kind: ExtraKind;
  description: string;
  /** «150000.00» или null — сумма ещё не известна */
  amount: string | null;
  createdBy: string;
  creatorName: string | null;
  createdAt: string;
  version: number;
};

/** Итог по доп. заказам (только с указанной суммой) и сколько из них без суммы. */
export function extraOrdersTotal(items: Pick<ExtraOrderDTO, "amount">[]): { total: string; withoutAmount: number } {
  let sum = 0n;
  let withoutAmount = 0;
  for (const i of items) {
    if (i.amount === null) withoutAmount++;
    else sum += toTiyn(i.amount);
  }
  return { total: fromTiyn(sum), withoutAmount };
}
