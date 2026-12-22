"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { addIgnoredPhoneSchema, createUserSchema, removeIgnoredPhoneSchema, resetPasswordSchema, setUserPhoneSchema, setActiveSchema, setAutoAssignSchema, setCanReversePaymentsSchema, setPipelineAccessSchema, setRoleSchema, setTeamSchema, transferDealsSchema } from "@/lib/validation/users";
import { defineAction } from "@/lib/server/action";
import { auditEvent } from "@/lib/server/audit";
import { AppError, conflict, mapDbError } from "@/lib/server/errors";
import { errorFields, log } from "@/lib/server/log";
import { generateTempPassword } from "@/lib/server/passwords";
import { createAdminClient } from "@/lib/server/supabase/admin";

const BAN_FOREVER = "876000h"; // ~100 лет: отключённый сотрудник не может обновить токен

export const createUserAction = defineAction({
  name: "admin.createUser",
  schema: createUserSchema,
  roles: ["admin"],
  rateLimit: { scope: "admin_create_user", max: 30, windowSec: 3600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const tempPassword = generateTempPassword();

    // роль НЕ кладём в metadata пользователя: роль живёт только в profiles
    const { data, error } = await admin.auth.admin.createUser({ email: input.email, password: tempPassword, email_confirm: true });
    if (error || !data.user) {
      if (error && (error.code === "email_exists" || /already/i.test(error.message))) {
        throw new AppError("conflict", "Сотрудник с такой почтой уже есть.");
      }
      log.error("admin_create_user_failed", { request_id: requestId, ...errorFields(error) });
      throw new AppError("internal", "Не удалось создать сотрудника. Попробуйте ещё раз.");
    }

    const { error: profileError } = await admin.from("profiles").insert({
      id: data.user.id,
      full_name: input.fullName,
      email: input.email,
      role: input.role,
      phone_e164: input.phone,
      must_change_password: true,
    });
    if (profileError) {
      // откат: пользователь Auth без профиля не нужен
      await admin.auth.admin.deleteUser(data.user.id);
      throw mapDbError(profileError);
    }

    await auditEvent({ action: "user.created", actorId: user.id, table: "profiles", recordId: data.user.id, meta: { role: input.role }, requestId });
    revalidatePath("/admin/users");
    // временный пароль показывается руководителю один раз — передать сотруднику лично
    return { email: input.email, tempPassword };
  },
});

export const setRoleAction = defineAction({
  name: "admin.setRole",
  schema: setRoleSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("profiles")
      .update({ role: input.role })
      .eq("id", input.userId)
      .eq("version", input.version)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error); // guard:last_admin → понятное сообщение
    if (!data) throw conflict();
    await auditEvent({ action: "user.role_changed", actorId: user.id, table: "profiles", recordId: input.userId, meta: { role: input.role }, requestId });
    revalidatePath("/admin/users");
    return { ok: true };
  },
});

/** Отдел: «Цех» получает уведомления о заказах в воронке «Цех» и примечаниях к ним. */
export const setTeamAction = defineAction({
  name: "admin.setTeam",
  schema: setTeamSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.from("profiles").update({ team: input.team }).eq("id", input.userId).select("id").maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    await auditEvent({ action: "user.team_changed", actorId: user.id, table: "profiles", recordId: input.userId, meta: { team: input.team }, requestId });
    revalidatePath("/admin/users");
    return { ok: true };
  },
});

/** «Получает новые заявки»: заявки из WhatsApp, с сайта и пропущенные звонки раздаются этим сотрудникам по кругу. */
export const setAutoAssignAction = defineAction({
  name: "admin.setAutoAssign",
  schema: setAutoAssignSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.from("profiles").update({ auto_assign: input.autoAssign }).eq("id", input.userId).select("id").maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidatePath("/admin/users");
    return { ok: true };
  },
});

/** «Может сторнировать оплаты»: исправлять ошибочно внесённые оплаты без руководителя. Пишется в журнал действий. */
export const setCanReversePaymentsAction = defineAction({
  name: "admin.setCanReversePayments",
  schema: setCanReversePaymentsSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("profiles")
      .update({ can_reverse_payments: input.canReversePayments })
      .eq("id", input.userId)
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    await auditEvent({
      action: "user.reverse_payments_changed",
      actorId: user.id,
      table: "profiles",
      recordId: input.userId,
      meta: { can_reverse_payments: input.canReversePayments },
      requestId,
    });
    revalidatePath("/admin/users");
    return { ok: true };
  },
});

/**
 * «Видит все карточки Цеха / Продаж»: менеджер видит всю воронку, а не только свои сделки. Только смотреть — вести
 * чужую сделку галочка не даёт. Руководителю не нужна (он видит всё). Пишется в журнал действий.
 */
export const setPipelineAccessAction = defineAction({
  name: "admin.setPipelineAccess",
  schema: setPipelineAccessSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const column = input.pipeline === "workshop" ? "sees_workshop_deals" : "sees_sales_deals";
    const { data, error } = await admin
      .from("profiles")
      .update(input.pipeline === "workshop" ? { sees_workshop_deals: input.on } : { sees_sales_deals: input.on })
      .eq("id", input.userId)
      .eq("role", "manager")
      .select("id")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw new AppError("guard", "Галочка — только у менеджеров: руководитель и так видит всё, замерщик — только свои замеры.");
    await auditEvent({ action: "user.pipeline_access_changed", actorId: user.id, table: "profiles", recordId: input.userId, meta: { [column]: input.on }, requestId });
    revalidatePath("/admin/users");
    return { ok: true };
  },
});

export const setActiveAction = defineAction({
  name: "admin.setActive",
  schema: setActiveSchema,
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    if (input.userId === user.id) throw new AppError("guard", "Нельзя отключить самого себя.");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });

    // сначала профиль: доступ к приложению и данным пропадает сразу (проверка active на каждом запросе и в RLS)
    const { data, error } = await admin.from("profiles").update({ active: input.active }).eq("id", input.userId).select("id").maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw new AppError("not_found", "Сотрудник не найден.");

    // затем бан в Auth: нельзя обновить токен и войти заново
    const { error: banError } = await admin.auth.admin.updateUserById(input.userId, { ban_duration: input.active ? "none" : BAN_FOREVER });
    if (banError) log.error("admin_ban_failed", { request_id: requestId, ...errorFields(banError) });

    await auditEvent({ action: input.active ? "user.reactivated" : "user.deactivated", actorId: user.id, table: "profiles", recordId: input.userId, requestId });
    revalidatePath("/admin/users");
    return { ok: true };
  },
});

/**
 * Передать все открытые сделки сотрудника другому — при уходе или на время больничного. Открытые задачи уходят вместе
 * со сделками; оплаты и успешные сделки, что были до передачи, остаются за прежним ответственным.
 */
export const transferDealsAction = defineAction({
  name: "admin.transferDeals",
  schema: transferDealsSchema,
  roles: ["admin"],
  rateLimit: { scope: "deals_transfer", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_transfer_deals", { p_actor: user.id, p_deals: null, p_from: input.fromId, p_to: input.toId });
    if (error) throw mapDbError(error); // кому передать — только активному сотруднику продаж или руководителю (проверяет база)
    const count = z.number().int().parse(data);
    await auditEvent({ action: "deals.transferred", actorId: user.id, table: "profiles", recordId: input.fromId, requestId, meta: { to: input.toId, count } });
    revalidatePath("/admin/users");
    revalidatePath("/deals");
    revalidatePath("/tasks");
    revalidatePath("/");
    return { count };
  },
});

export const resetPasswordAction = defineAction({
  name: "admin.resetPassword",
  schema: resetPasswordSchema,
  roles: ["admin"],
  rateLimit: { scope: "admin_reset_password", max: 20, windowSec: 3600 },
  handler: async (input, { user, requestId }) => {
    if (input.userId === user.id) throw new AppError("guard", "Свой пароль меняется в профиле.");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const tempPassword = generateTempPassword();
    const { error } = await admin.auth.admin.updateUserById(input.userId, { password: tempPassword });
    if (error) {
      log.error("admin_reset_password_failed", { request_id: requestId, ...errorFields(error) });
      throw new AppError("internal", "Не удалось сбросить пароль.");
    }
    const { error: flagErr } = await admin.from("profiles").update({ must_change_password: true }).eq("id", input.userId);
    if (flagErr) throw mapDbError(flagErr);
    await auditEvent({ action: "user.password_reset", actorId: user.id, table: "profiles", recordId: input.userId, requestId });
    revalidatePath("/admin/users");
    return { tempPassword };
  },
});

/**
 * Раздача общих сделок: пока включена — открытые сделки, что были до 06.11, видны всем менеджерам с кнопкой
 * «Взять эту сделку». Выключить — оставшиеся общие остаются у текущих ответственных и пропадают у остальных.
 * Пишется в журнал (аудит настроек).
 */
export const setSharedPoolAction = defineAction({
  name: "admin.setSharedPool",
  schema: z.strictObject({ open: z.boolean() }),
  roles: ["admin"],
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.from("settings").update({ shared_pool: input.open }).eq("id", true);
    if (error) throw mapDbError(error);
    revalidatePath("/", "layout");
    return { ok: true };
  },
});

// ── «Не заявки» ──
// Телефоны сотрудников (и свой) и отдельный список номеров: входящие с них не становятся «Новой заявкой», чат не
// «ждёт ответа», ИИ не отвечает. Клиенты с этими номерами пересчитываются базой сами. Всё пишется в журнал.

export const setUserPhoneAction = defineAction({
  name: "admin.setUserPhone",
  schema: setUserPhoneSchema,
  roles: ["admin"],
  rateLimit: { scope: "admin_phones", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.from("profiles").update({ phone_e164: input.phone ?? null }).eq("id", input.userId).select("id").maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidatePath("/admin/users");
    return { ok: true };
  },
});

export const addIgnoredPhoneAction = defineAction({
  name: "admin.addIgnoredPhone",
  schema: addIgnoredPhoneSchema,
  roles: ["admin"],
  rateLimit: { scope: "admin_phones", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.from("ignored_phones").insert({ phone_e164: input.phone, label: input.label, created_by: user.id });
    if (error) {
      if (error.code === "23505") throw new AppError("conflict", "Этот номер уже в списке.");
      throw mapDbError(error);
    }
    revalidatePath("/admin/users");
    return { ok: true };
  },
});

export const removeIgnoredPhoneAction = defineAction({
  name: "admin.removeIgnoredPhone",
  schema: removeIgnoredPhoneSchema,
  roles: ["admin"],
  rateLimit: { scope: "admin_phones", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin
      .from("ignored_phones")
      .update({ deleted_at: new Date().toISOString(), deleted_by: user.id })
      .eq("id", input.id)
      .is("deleted_at", null);
    if (error) throw mapDbError(error);
    revalidatePath("/admin/users");
    return { ok: true };
  },
});
