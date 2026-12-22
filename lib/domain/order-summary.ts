import { z } from "zod";
import { plural } from "./dates";
import { COATING_LABEL, COATINGS } from "./measurement-form";

// «Что заказал клиент» на карточке доски цеха: то, что вписал менеджер, иначе — сводка дверей
// по бланку замера (или по пожеланиям клиента, если замера с дверями нет). Считает база (deal_board_items.order_doors).

export const ORDER_SUMMARY_MAX = 160;

export const orderDoorsSchema = z.object({
  src: z.enum(["measurement", "wishes"]),
  doors: z.number().int().min(0),
  coatings: z.record(z.string(), z.number().int().min(0)),
});
export type OrderDoors = z.infer<typeof orderDoorsSchema>;

function isCoating(k: string): k is (typeof COATINGS)[number] {
  return (COATINGS as readonly string[]).includes(k);
}

/** «6 дверей: шпон ×4, покраска ×2»; одно покрытие у всех дверей — «3 двери: шпон». */
export function orderDoorsText(o: OrderDoors): string | null {
  if (o.doors <= 0) return null;
  const doors = `${o.doors} ${plural(o.doors, "дверь", "двери", "дверей")}`;
  const coatings = Object.entries(o.coatings)
    .filter((e): e is [(typeof COATINGS)[number], number] => isCoating(e[0]) && e[1] > 0)
    .sort((a, b) => b[1] - a[1] || COATINGS.indexOf(a[0]) - COATINGS.indexOf(b[0]));
  if (!coatings.length) return doors;
  const single = coatings.length === 1 && coatings[0]![1] === o.doors;
  const parts = coatings.map(([k, n]) => `${COATING_LABEL[k].toLowerCase()}${single ? "" : ` ×${n}`}`);
  return `${doors}: ${parts.join(", ")}`;
}

/** Строка для карточки: вписанное менеджером важнее сводки. auto — подставлено из бланка/пожеланий. */
export function orderLine(summary: string | null, doors: OrderDoors | null): { text: string; auto: boolean } | null {
  const own = summary?.trim();
  if (own) return { text: own, auto: false };
  const fromDoors = doors ? orderDoorsText(doors) : null;
  return fromDoors ? { text: fromDoors, auto: true } : null;
}
