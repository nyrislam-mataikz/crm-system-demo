import { toTiyn } from "./money";

/**
 * Состояние оплаты сделки для метки на карточке:
 * none — оплат нет (метки нет); partial — что-то внесено, но меньше нужной предоплаты;
 * prepaid — предоплата набрана (зелёная, как раньше); full — оплачено 100% (сплошная зелёная заливка).
 */
export type PaymentState = { state: "none" } | { state: "partial" | "prepaid" | "full"; share: number | null };

export function paymentState(amount: string | null, netPaid: string, requiredPrepayment: string | null): PaymentState {
  const paid = toTiyn(netPaid);
  if (paid <= 0n) return { state: "none" };
  const total = amount ? toTiyn(amount) : 0n;
  // доля — вниз до целого процента: 99,99% не выдаём за 100%
  const share = total > 0n ? Number((paid * 100n) / total) : null;
  if (total > 0n && paid >= total) return { state: "full", share: Math.min(share ?? 100, 100) };
  const enough = requiredPrepayment ? paid >= toTiyn(requiredPrepayment) : true;
  return { state: enough ? "prepaid" : "partial", share };
}
