"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { bizWallTimeToUtc } from "@/lib/domain/dates";
import { defineAction } from "@/lib/server/action";
import { auditEvent } from "@/lib/server/audit";
import { mapDbError } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { removeTeamFiles } from "@/lib/server/team/media";
import {
  teamCreateTaskSchema,
  teamGroupSchema,
  teamChatIdSchema,
  teamMarkReadSchema,
  teamMessageIdSchema,
  teamOpenDirectSchema,
  teamSendTextSchema,
  teamTaskIdSchema,
  teamUpdateGroupSchema,
} from "@/lib/validation/team-chat";

// Внутренний чат команды. Права и правила — в svc_team_* (база): участник чата, группы — руководитель,
// задачи — руководитель и менеджеры. Здесь — роль, вход, лимит и запись.

const ALL = ["admin", "manager", "measurer"] as const;

/** Личный чат с коллегой (создаётся при первом открытии). */
export const openTeamDirectAction = defineAction({
  name: "team.open_direct",
  schema: teamOpenDirectSchema,
  roles: ALL,
  rateLimit: { scope: "team_open", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_team_open_direct", { p_actor: user.id, p_other: input.userId });
    if (error) throw mapDbError(error);
    return { chatId: z.uuid().parse(data) };
  },
});

export const sendTeamTextAction = defineAction({
  name: "team.send_text",
  schema: teamSendTextSchema,
  roles: ALL,
  rateLimit: { scope: "team_send", max: 60, windowSec: 60 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_team_send", {
      p_actor: user.id,
      p_chat: input.chatId,
      p_client_msg_id: input.clientMsgId,
      p_body: input.text,
      p_media: null,
    });
    if (error) throw mapDbError(error);
    const row = z.array(z.object({ id: z.uuid(), seq: z.number() })).length(1).parse(data)[0]!;
    return { id: row.id, seq: row.seq };
  },
});

export const markTeamReadAction = defineAction({
  name: "team.mark_read",
  schema: teamMarkReadSchema,
  roles: ALL,
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.rpc("svc_team_mark_read", { p_actor: user.id, p_chat: input.chatId, p_seq: input.seq });
    if (error) throw mapDbError(error);
    return { ok: true };
  },
});

/** Удалить своё сообщение (руководитель — любое в группе): текст стирается, файл удаляется из хранилища. */
export const deleteTeamMessageAction = defineAction({
  name: "team.delete_message",
  schema: teamMessageIdSchema,
  roles: ALL,
  rateLimit: { scope: "team_delete", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_team_delete_message", { p_actor: user.id, p_message: input.messageId });
    if (error) throw mapDbError(error);
    const path = z.string().nullable().parse(data ?? null);
    // хранилище не ответило — сообщение всё равно удалено (в чате файла уже нет), ошибка — в логе для ручной очистки
    if (path) await removeTeamFiles([path], requestId);
    return { ok: true };
  },
});

export const createTeamGroupAction = defineAction({
  name: "team.create_group",
  schema: teamGroupSchema,
  roles: ["admin"],
  rateLimit: { scope: "team_group", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_team_create_group", { p_actor: user.id, p_title: input.title, p_members: input.memberIds });
    if (error) throw mapDbError(error);
    const chatId = z.uuid().parse(data);
    await auditEvent({ action: "team.group_created", actorId: user.id, table: "team_chats", recordId: chatId, requestId, meta: { members: input.memberIds.length } });
    return { chatId };
  },
});

export const updateTeamGroupAction = defineAction({
  name: "team.update_group",
  schema: teamUpdateGroupSchema,
  roles: ["admin"],
  rateLimit: { scope: "team_group", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.rpc("svc_team_update_group", { p_actor: user.id, p_chat: input.chatId, p_title: input.title, p_members: input.memberIds });
    if (error) throw mapDbError(error);
    await auditEvent({ action: "team.group_updated", actorId: user.id, table: "team_chats", recordId: input.chatId, requestId, meta: { members: input.memberIds.length } });
    return { ok: true };
  },
});

export const archiveTeamGroupAction = defineAction({
  name: "team.archive_group",
  schema: teamChatIdSchema,
  roles: ["admin"],
  rateLimit: { scope: "team_group", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin.rpc("svc_team_archive_group", { p_actor: user.id, p_chat: input.chatId });
    if (error) throw mapDbError(error);
    await auditEvent({ action: "team.group_archived", actorId: user.id, table: "team_chats", recordId: input.chatId, requestId });
    return { ok: true };
  },
});

/** Задача из чата: одному, общая на нескольких или каждому своя. Попадает в «Задачи» исполнителей. */
export const createTeamTaskAction = defineAction({
  name: "team.create_task",
  schema: teamCreateTaskSchema,
  roles: ["admin", "manager"],
  rateLimit: { scope: "team_task", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    // срок вводится по времени Алматы, хранится в UTC
    const dueAt = bizWallTimeToUtc(input.dueDate, input.dueTime).toISOString();
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_team_create_task", {
      p_actor: user.id,
      p_chat: input.chatId,
      p_client_msg_id: input.clientMsgId,
      p_mode: input.mode,
      p_assignees: input.assigneeIds,
      p_title: input.title,
      p_description: input.description ?? null,
      p_due_at: dueAt,
    });
    if (error) throw mapDbError(error);
    revalidatePath("/tasks");
    revalidatePath("/");
    return { messageId: z.uuid().parse(data) };
  },
});

/** Отменить задачу из чата целиком (постановщик или руководитель). */
export const cancelTeamTaskAction = defineAction({
  name: "team.cancel_task",
  schema: teamTaskIdSchema,
  roles: ["admin", "manager"],
  rateLimit: { scope: "team_task", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_team_cancel_task", { p_actor: user.id, p_team_task: input.teamTaskId });
    if (error) throw mapDbError(error);
    revalidatePath("/tasks");
    revalidatePath("/");
    return { cancelled: z.number().int().parse(data) };
  },
});
