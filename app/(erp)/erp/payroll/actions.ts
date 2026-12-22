"use server";

import { revalidatePath } from "next/cache";
import { monthStart } from "@/lib/domain/erp";
import { defineAction } from "@/lib/server/action";
import { conflict, mapDbError, notFound } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { addAdvanceSchema, closePayslipSchema, reverseAdvanceSchema, saveCompensationSchema, voidPayslipSchema } from "@/lib/validation/erp";

// Зарплата: оклад и процент, авансы, закрытие месяца. Только руководитель (с MFA — requireActor).
// Деньги идут строками («125000.00») до самой базы. Суммы сотрудников в логи не пишем.

function revalidate() {
  revalidatePath("/erp/payroll");
  revalidatePath("/erp/my-plan");
  revalidatePath("/erp");
}

export const saveCompensationAction = defineAction({
  name: "erp.compensation.save",
  schema: saveCompensationSchema,
  roles: ["admin"],
  rateLimit: { scope: "erp_comp", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data: emp, error: empErr } = await admin.from("profiles").select("id").eq("id", input.employeeId).in("role", ["admin", "manager"]).maybeSingle();
    if (empErr) throw mapDbError(empErr);
    if (!emp) throw notFound();
    const values = { base_salary: input.baseSalary, commission_percent: input.commissionPercent, commission_basis: input.commissionBasis, note: input.note ?? null };
    // та же дата начала — правка записи; новая дата — новая запись (история окладов сохраняется)
    const { data: existing, error: exErr } = await admin.from("erp_compensation").select("id").eq("employee_id", input.employeeId).eq("effective_from", input.effectiveFrom).maybeSingle();
    if (exErr) throw mapDbError(exErr);
    // правка существующей записи — только с её версией (две правки подряд не затирают друг друга молча)
    if (existing && input.version === null) throw conflict();
    const q = existing
      ? admin.from("erp_compensation").update(values).eq("id", existing.id).eq("version", input.version ?? -1).select("id").maybeSingle()
      : admin.from("erp_compensation").insert({ employee_id: input.employeeId, effective_from: input.effectiveFrom, created_by: user.id, ...values }).select("id").maybeSingle();
    const { data, error } = await q;
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidate();
    return { id: data.id as string };
  },
});

export const addAdvanceAction = defineAction({
  name: "erp.advance.add",
  schema: addAdvanceSchema,
  roles: ["admin"],
  rateLimit: { scope: "erp_advance", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data: emp, error: empErr } = await admin.from("profiles").select("id").eq("id", input.employeeId).in("role", ["admin", "manager"]).maybeSingle();
    if (empErr) throw mapDbError(empErr);
    if (!emp) throw notFound();
    const { data, error } = await admin
      .from("erp_advances")
      .insert({ employee_id: input.employeeId, paid_on: input.paidOn, amount: input.amount, comment: input.comment ?? null, created_by: user.id })
      .select("id")
      .single();
    if (error) throw mapDbError(error);
    revalidate();
    return { id: data.id as string };
  },
});

export const reverseAdvanceAction = defineAction({
  name: "erp.advance.reverse",
  schema: reverseAdvanceSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data: orig, error: origErr } = await admin.from("erp_advances").select("id, employee_id, amount::text, paid_on, reverses_advance_id").eq("id", input.id).maybeSingle();
    if (origErr) throw mapDbError(origErr);
    if (!orig || orig.reverses_advance_id) throw notFound();
    const { data, error } = await admin
      .from("erp_advances")
      .insert({
        employee_id: orig.employee_id,
        paid_on: orig.paid_on,
        amount: `-${String(orig.amount)}`,
        comment: input.comment,
        reverses_advance_id: orig.id,
        created_by: user.id,
      })
      .select("id")
      .single();
    if (error) {
      if (error.code === "23505") throw conflict();
      throw mapDbError(error);
    }
    revalidate();
    return { id: data.id as string };
  },
});

export const closePayslipAction = defineAction({
  name: "erp.payslip.close",
  schema: closePayslipSchema,
  roles: ["admin"],
  rateLimit: { scope: "erp_close", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_erp_close_payslip", { p_actor: user.id, p_employee: input.employeeId, p_month: monthStart(input.month) });
    if (error) throw mapDbError(error);
    revalidate();
    return { id: data as string };
  },
});

export const voidPayslipAction = defineAction({
  name: "erp.payslip.void",
  schema: voidPayslipSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("erp_payslips")
      .update({ voided_at: new Date().toISOString(), voided_by: user.id, void_reason: input.reason })
      .eq("id", input.id)
      .is("voided_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw notFound();
    revalidate();
    return { ok: true };
  },
});
