"use server";

import { revalidatePath } from "next/cache";
import { defineAction } from "@/lib/server/action";
import { conflict, mapDbError, notFound } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { addExpenseSchema, updateExpenseSchema, voidExpenseSchema } from "@/lib/validation/erp";

// Расходы (аренда, коммунальные и прочее): только руководитель. Удаления нет — аннулирование с причиной.

function revalidate() {
  revalidatePath("/erp/expenses");
  revalidatePath("/erp");
}

async function assertCategory(admin: ReturnType<typeof createAdminClient>, id: string): Promise<void> {
  const { data, error } = await admin.from("erp_expense_categories").select("id").eq("id", id).is("archived_at", null).maybeSingle();
  if (error) throw mapDbError(error);
  if (!data) throw notFound();
}

export const addExpenseAction = defineAction({
  name: "erp.expense.add",
  schema: addExpenseSchema,
  roles: ["admin"],
  rateLimit: { scope: "erp_expense", max: 120, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    await assertCategory(admin, input.categoryId);
    const { data, error } = await admin
      .from("erp_expenses")
      .insert({ category_id: input.categoryId, spent_on: input.spentOn, amount: input.amount, comment: input.comment ?? null, created_by: user.id })
      .select("id")
      .single();
    if (error) throw mapDbError(error);
    revalidate();
    return { id: data.id as string };
  },
});

export const updateExpenseAction = defineAction({
  name: "erp.expense.update",
  schema: updateExpenseSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    await assertCategory(admin, input.categoryId);
    const { data, error } = await admin
      .from("erp_expenses")
      .update({ category_id: input.categoryId, spent_on: input.spentOn, amount: input.amount, comment: input.comment ?? null })
      .eq("id", input.id)
      .eq("version", input.version)
      .is("voided_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) {
      const { data: exists } = await admin.from("erp_expenses").select("id").eq("id", input.id).is("voided_at", null).maybeSingle();
      throw exists ? conflict() : notFound();
    }
    revalidate();
    return { ok: true };
  },
});

export const voidExpenseAction = defineAction({
  name: "erp.expense.void",
  schema: voidExpenseSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("erp_expenses")
      .update({ voided_at: new Date().toISOString(), voided_by: user.id, void_reason: input.reason })
      .eq("id", input.id)
      .eq("version", input.version)
      .is("voided_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidate();
    return { ok: true };
  },
});
