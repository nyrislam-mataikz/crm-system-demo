"use server";

import { revalidatePath } from "next/cache";
import { buildSystemPrompt, parseReply } from "@/lib/ai/prompt";
import { addKnowledgeSchema, deleteKnowledgeSchema, saveAiSettingsSchema, testAiSchema, updateKnowledgeSchema } from "@/lib/validation/ai";
import { defineAction } from "@/lib/server/action";
import { AI_ERROR_TEXT, AiError } from "@/lib/server/ai/errors";
import { aiGenerate } from "@/lib/server/ai/llm";
import { listAiKnowledge } from "@/lib/server/dal/ai";
import { AppError, conflict, mapDbError } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";

// Вкладка «ИИ» — только руководитель. Изменения настроек и базы знаний пишутся в журнал действий триггерами базы.

const ADMIN = ["admin"] as const;

export const saveAiSettingsAction = defineAction({
  name: "ai.saveSettings",
  schema: saveAiSettingsSchema,
  roles: ADMIN,
  rateLimit: { scope: "ai_settings", max: 60, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("ai_settings")
      .update({
        enabled: input.enabled,
        instructions: input.instructions,
        schedule: input.schedule,
        reply_delay_sec: input.replyDelaySec,
        manager_pause_min: input.managerPauseMin,
        handoff_enabled: input.handoffEnabled,
        new_clients_only: input.newClientsOnly,
        updated_by: user.id,
      })
      .eq("id", true)
      .eq("version", input.version)
      .select("version")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidatePath("/admin/ai");
    return { version: (data as { version: number }).version };
  },
});

export const addKnowledgeAction = defineAction({
  name: "ai.kbAdd",
  schema: addKnowledgeSchema,
  roles: ADMIN,
  rateLimit: { scope: "ai_kb", max: 100, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.from("ai_knowledge").insert({ title: input.title, content: input.content, created_by: user.id }).select("id").single();
    if (error) throw mapDbError(error);
    revalidatePath("/admin/ai");
    return { id: (data as { id: string }).id };
  },
});

export const updateKnowledgeAction = defineAction({
  name: "ai.kbUpdate",
  schema: updateKnowledgeSchema,
  roles: ADMIN,
  rateLimit: { scope: "ai_kb", max: 100, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin
      .from("ai_knowledge")
      .update({ title: input.title, content: input.content })
      .eq("id", input.id)
      .eq("version", input.version)
      .is("deleted_at", null)
      .select("version")
      .maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw conflict();
    revalidatePath("/admin/ai");
    return { version: (data as { version: number }).version };
  },
});

export const deleteKnowledgeAction = defineAction({
  name: "ai.kbDelete",
  schema: deleteKnowledgeSchema,
  roles: ADMIN,
  handler: async (input, { user, requestId }) => {
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { error } = await admin
      .from("ai_knowledge")
      .update({ deleted_at: new Date().toISOString(), deleted_by: user.id })
      .eq("id", input.id)
      .is("deleted_at", null);
    if (error) throw mapDbError(error);
    revalidatePath("/admin/ai");
    return { id: input.id };
  },
});

/** Проверка: что ответил бы ИИ на эту переписку (клиенту ничего не уходит). Тратит один запрос к ИИ (копейки). */
export const testAiAction = defineAction({
  name: "ai.test",
  schema: testAiSchema,
  roles: ADMIN,
  rateLimit: { scope: "ai_test", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const knowledge = await listAiKnowledge(user);
    const system = buildSystemPrompt({ instructions: input.instructions, knowledge, handoffEnabled: input.handoffEnabled });
    try {
      const res = await aiGenerate({ system, turns: input.messages.map((m) => ({ role: m.role, text: m.text })), json: true, temperature: 0.4 }, requestId);
      const answer = parseReply(res.text);
      return { reply: answer.reply, handoff: answer.handoff, model: res.model };
    } catch (err) {
      if (err instanceof AiError) throw new AppError("invalid", AI_ERROR_TEXT[err.kind]);
      throw err;
    }
  },
});
