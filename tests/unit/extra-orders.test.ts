import { describe, expect, it } from "vitest";
import { extraOrdersTotal } from "@/lib/domain/extra-orders";
import { addExtraOrderSchema, updateExtraOrderSchema } from "@/lib/validation/deals";

const dealId = "6efb042c-6be3-41e3-8c29-9ff729b4b53a";

describe("доп. заказы сделки", () => {
  it("итог — только по заказам с суммой, без float", () => {
    expect(extraOrdersTotal([{ amount: "850000.00" }, { amount: null }, { amount: "0.10" }, { amount: "0.20" }])).toEqual({ total: "850000.30", withoutAmount: 1 });
    expect(extraOrdersTotal([])).toEqual({ total: "0.00", withoutAmount: 0 });
  });

  it("ввод: вид из списка, описание обязательно, сумма по желанию", () => {
    expect(addExtraOrderSchema.parse({ dealId, kind: "stairs", description: "  Лестница  ", amount: "850000" })).toMatchObject({ description: "Лестница", amount: "850000.00" });
    expect(addExtraOrderSchema.parse({ dealId, kind: "furniture", description: "Шкаф", amount: "" }).amount).toBeNull();
    expect(addExtraOrderSchema.safeParse({ dealId, kind: "kitchen", description: "Кухня" }).success).toBe(false);
    expect(addExtraOrderSchema.safeParse({ dealId, kind: "other", description: "   " }).success).toBe(false);
    expect(addExtraOrderSchema.safeParse({ dealId, kind: "other", description: "x", amount: "-5" }).success).toBe(false);
    expect(addExtraOrderSchema.safeParse({ dealId, kind: "other", description: "x", price: 1 }).success).toBe(false);
  });

  it("правка — с версией", () => {
    expect(updateExtraOrderSchema.safeParse({ orderId: dealId, kind: "partition", description: "Перегородка" }).success).toBe(false);
    expect(updateExtraOrderSchema.safeParse({ orderId: dealId, version: 2, kind: "partition", description: "Перегородка", amount: "120000" }).success).toBe(true);
  });
});
