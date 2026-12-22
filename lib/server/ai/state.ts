import "server-only";
import { z } from "zod";
import { aiConfigured } from "./llm";
import { createAdminClient } from "../supabase/admin";
import { createUserClient } from "../supabase/user";
import { isWaRequest } from "../wa-host";
import { isPaused } from "@/lib/ai/dialog";

// Состояние ИИ для окна чата: включён ли ИИ вообще (настройка руководителя — сотрудникам напрямую не видна, отдаём
// только «да/нет») и выключен ли он в этом чате.

let cache: { at: number; on: boolean; newOnly: boolean } | null = null;

/** ИИ включён руководителем (и ключ ИИ задан) и в каком режиме — ответ кэшируется на 30 секунд. */
async function aiSettings(requestId: string): Promise<{ on: boolean; newOnly: boolean }> {
  if (!aiConfigured()) return { on: false, newOnly: false };
  if (cache && Date.now() - cache.at < 30_000) return cache;
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.from("ai_settings").select("enabled, new_clients_only").eq("id", true).maybeSingle();
  const row = data as { enabled?: boolean; new_clients_only?: boolean } | null;
  cache = { at: Date.now(), on: !error && row?.enabled === true, newOnly: !error && row?.new_clients_only === true };
  return cache;
}

/**
 * on — отвечает; off — выключен в этом чате; paused — передал менеджеру и молчит;
 * not_new — режим «только новым клиентам», а клиент писал раньше или сотрудник уже ответил сам: ИИ здесь не отвечает.
 */
export type ThreadAiDTO = { state: "on" | "off" | "paused" | "not_new"; until: string | null };

/** Для чата WhatsApp при включённом ИИ — его состояние в этом чате; иначе null (переключатель не показываем). */
export async function threadAiState(threadId: string, chatType: string, requestId: string): Promise<ThreadAiDTO | null> {
  if (chatType !== "whatsapp") return null;
  const ai = await aiSettings(requestId);
  if (!ai.on) return null;
  // доступ к чату уже проверен (getThread); на адресе WhatsApp для менеджеров чаты видны все — читаем без RLS сделок
  const db = (await isWaRequest()) ? createAdminClient({ actorId: null, actorKind: "system", requestId }) : await createUserClient();
  const { data, error } = await db.from("chat_threads").select("ai_paused_until, ai_new_client").eq("id", threadId).maybeSingle();
  if (error || !data) return null;
  const t = z.object({ ai_paused_until: z.string().nullable(), ai_new_client: z.boolean() }).parse(data);
  if (ai.newOnly && !t.ai_new_client) return { state: "not_new", until: null };
  if (t.ai_paused_until === "infinity") return { state: "off", until: null };
  return isPaused(t.ai_paused_until) ? { state: "paused", until: t.ai_paused_until } : { state: "on", until: null };
}
