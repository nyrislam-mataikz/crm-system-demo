import "server-only";
import { z } from "zod";
import { bizToday, bizWallTimeToUtc } from "@/lib/domain/dates";
import type { SessionUser } from "../auth";
import { mapDbError, forbidden } from "../errors";
import { createUserClient } from "../supabase/user";

// Вкладка «ИИ»: настройки, база знаний, журнал работы. Читает только руководитель (RLS тоже).

function assertAdmin(user: SessionUser) {
  if (user.role !== "admin") throw forbidden();
}

export type AiSettingsDTO = {
  enabled: boolean;
  instructions: string;
  schedule: "always" | "off_hours" | "work_hours";
  replyDelaySec: number;
  managerPauseMin: number;
  handoffEnabled: boolean;
  /** отвечать только новым клиентам (раньше переписки не было; сотрудник в чат ещё не писал) */
  newClientsOnly: boolean;
  version: number;
  updatedAt: string;
};

const settingsRow = z.object({
  enabled: z.boolean(),
  instructions: z.string(),
  schedule: z.enum(["always", "off_hours", "work_hours"]),
  reply_delay_sec: z.number().int(),
  manager_pause_min: z.number().int(),
  handoff_enabled: z.boolean(),
  new_clients_only: z.boolean(),
  version: z.number().int(),
  updated_at: z.string(),
});

export async function getAiSettings(user: SessionUser): Promise<AiSettingsDTO> {
  assertAdmin(user);
  const db = await createUserClient();
  const { data, error } = await db
    .from("ai_settings")
    .select("enabled, instructions, schedule, reply_delay_sec, manager_pause_min, handoff_enabled, new_clients_only, version, updated_at")
    .eq("id", true)
    .single();
  if (error) throw mapDbError(error);
  const r = settingsRow.parse(data);
  return {
    enabled: r.enabled,
    instructions: r.instructions,
    schedule: r.schedule,
    replyDelaySec: r.reply_delay_sec,
    managerPauseMin: r.manager_pause_min,
    handoffEnabled: r.handoff_enabled,
    newClientsOnly: r.new_clients_only,
    version: r.version,
    updatedAt: r.updated_at,
  };
}

export type AiKnowledgeDTO = { id: string; title: string; content: string; version: number; updatedAt: string };

export async function listAiKnowledge(user: SessionUser): Promise<AiKnowledgeDTO[]> {
  assertAdmin(user);
  const db = await createUserClient();
  const { data, error } = await db.from("ai_knowledge").select("id, title, content, version, updated_at").order("created_at").limit(500);
  if (error) throw mapDbError(error);
  return z
    .array(z.object({ id: z.uuid(), title: z.string(), content: z.string(), version: z.number().int(), updated_at: z.string() }))
    .parse(data ?? [])
    .map((r) => ({ id: r.id, title: r.title, content: r.content, version: r.version, updatedAt: r.updated_at }));
}

export type AiRunDTO = { id: number; outcome: string; error: string | null; at: string; dealNumber: number | null };
export type AiStatsDTO = { today: Record<string, number>; recent: AiRunDTO[] };

const runRow = z.object({
  id: z.number().int(),
  outcome: z.string(),
  error: z.string().nullable(),
  created_at: z.string(),
  thread: z.object({ deal: z.object({ number: z.number() }).nullable() }).nullable(),
});

/** Сегодня (по Алматы) — сколько раз ответил, передал менеджеру, промолчал из-за файла, ошибок; последние события. */
export async function getAiStats(user: SessionUser): Promise<AiStatsDTO> {
  assertAdmin(user);
  const db = await createUserClient();
  const since = bizWallTimeToUtc(bizToday(), "00:00").toISOString();
  const [today, recent] = await Promise.all([
    db.from("ai_runs").select("outcome").gte("created_at", since).limit(5000),
    db
      .from("ai_runs")
      .select("id, outcome, error, created_at, thread:chat_threads!ai_runs_thread_id_fkey(deal:deals!chat_threads_deal_id_fkey(number))")
      .order("created_at", { ascending: false })
      .limit(15),
  ]);
  if (today.error) throw mapDbError(today.error);
  if (recent.error) throw mapDbError(recent.error);
  const counts: Record<string, number> = {};
  for (const r of z.array(z.object({ outcome: z.string() })).parse(today.data ?? [])) counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
  return {
    today: counts,
    recent: z
      .array(runRow)
      .parse(recent.data ?? [])
      .map((r) => ({ id: r.id, outcome: r.outcome, error: r.error, at: r.created_at, dealNumber: r.thread?.deal?.number ?? null })),
  };
}
