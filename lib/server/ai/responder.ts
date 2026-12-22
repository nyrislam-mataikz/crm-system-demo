import "server-only";
import { z } from "zod";
import { buildTurns, decideBurst, isPaused, scheduleAllows, type AiMessage, type Schedule } from "@/lib/ai/dialog";
import { buildSystemPrompt, parseReply, type KbEntry } from "@/lib/ai/prompt";
import { CHAT_MEDIA_BUCKET, processPendingMedia } from "../chat/media";
import { derivedUuid, sendAiText } from "../chat/send";
import { errorFields, log } from "../log";
import { createAdminClient, type AdminClient } from "../supabase/admin";
import { AI_ERROR_TEXT, AiError } from "./errors";
import { aiConfigured, aiGenerate, aiModel, aiRetryAfterSec, aiTranscribe } from "./llm";

// ИИ-помощник: очередь ответов. Новое сообщение клиента ставит (или отодвигает) задачу чата в очереди; когда срок
// подошёл — задача берётся, проверяется всё, что может запретить ответ, и отправляется один ответ на всю «пачку».
// Повтор задачи безопасен: ответ на одно и то же сообщение клиента — один (ключ повтора от его id).

const AUDIO_MAX_BYTES = 15 * 1024 * 1024;
const HANDOFF_PAUSE_MS = 24 * 3600_000;
const MAX_ATTEMPTS = 4;

const settingsRow = z.object({
  enabled: z.boolean(),
  instructions: z.string(),
  schedule: z.enum(["always", "off_hours", "work_hours"]),
  manager_pause_min: z.number().int(),
  handoff_enabled: z.boolean(),
  new_clients_only: z.boolean(),
});
type AiSettings = z.infer<typeof settingsRow>;

async function loadSettings(admin: AdminClient): Promise<AiSettings | null> {
  const { data, error } = await admin.from("ai_settings").select("enabled, instructions, schedule, manager_pause_min, handoff_enabled, new_clients_only").eq("id", true).maybeSingle();
  if (error) throw error;
  const r = settingsRow.safeParse(data);
  return r.success ? r.data : null;
}

async function loadKnowledge(admin: AdminClient): Promise<KbEntry[]> {
  const { data, error } = await admin.from("ai_knowledge").select("title, content").is("deleted_at", null).order("created_at").limit(500);
  if (error) throw error;
  return z.array(z.object({ title: z.string(), content: z.string() })).parse(data ?? []);
}

const workRow = z.object({ work_days: z.array(z.number().int()), work_start: z.string(), work_end: z.string() });

async function loadWorkHours(admin: AdminClient) {
  const { data, error } = await admin.from("settings").select("work_days, work_start, work_end").eq("id", true).single();
  if (error) throw error;
  const r = workRow.parse(data);
  return { days: r.work_days, start: r.work_start, end: r.work_end };
}

const msgRow = z.object({
  id: z.uuid(),
  direction: z.enum(["in", "out"]),
  origin: z.string(),
  type: z.string(),
  body: z.string().nullable(),
  edited_body: z.string().nullable(),
  transcript: z.string().nullable(),
  msg_timestamp: z.string(),
  deleted_at: z.string().nullable(),
  media_status: z.string(),
  storage_path: z.string().nullable(),
  media_mime: z.string().nullable(),
  media_size: z.number().nullable(),
});
type MsgRow = z.infer<typeof msgRow>;
const MSG_SELECT = "id, direction, origin, type, body, edited_body, transcript, msg_timestamp, deleted_at, media_status, storage_path, media_mime, media_size";

async function loadMessages(admin: AdminClient, threadId: string): Promise<MsgRow[]> {
  const { data, error } = await admin
    .from("chat_messages")
    .select(MSG_SELECT)
    .eq("thread_id", threadId)
    .is("duplicate_of", null)
    .order("msg_timestamp", { ascending: false })
    .order("id", { ascending: false })
    .limit(40);
  if (error) throw error;
  return z.array(msgRow).parse(data ?? []).reverse();
}

const toAi = (r: MsgRow): AiMessage => ({
  id: r.id,
  direction: r.direction,
  origin: r.origin,
  type: r.type,
  body: r.edited_body ?? r.body,
  transcript: r.transcript,
  at: r.msg_timestamp,
  deleted: r.deleted_at !== null,
});

type RunOutcome = "replied" | "handoff" | "skipped_media" | "no_answer" | "error" | "quota";

async function recordRun(admin: AdminClient, r: { threadId: string; outcome: RunOutcome; model?: string | null; tokensIn?: number; tokensOut?: number; error?: string | null }) {
  const { error } = await admin.from("ai_runs").insert({
    thread_id: r.threadId,
    outcome: r.outcome,
    model: r.model ?? null,
    tokens_in: r.tokensIn ?? null,
    tokens_out: r.tokensOut ?? null,
    error: r.error ? r.error.slice(0, 300) : null,
  });
  if (error) log.warn("ai_run_log_failed", errorFields(error));
}

type Step = { retrySec: number | null };
const DONE: Step = { retrySec: null };

/** Голосовое → текст (запись слушает модель распознавания речи). «done» — расшифровка записана (возможно, пустая: речи не разобрать). */
async function transcribe(admin: AdminClient, row: MsgRow, requestId: string): Promise<"done" | "retry"> {
  let r = row;
  if (r.media_status === "pending") {
    await processPendingMedia({ ids: [r.id], limit: 1, budgetMs: 20_000, requestId });
    const { data, error } = await admin.from("chat_messages").select(MSG_SELECT).eq("id", r.id).single();
    if (error) throw error;
    r = msgRow.parse(data);
  }
  if (r.media_status === "pending") return "retry";
  let text = "";
  if (r.media_status === "stored" && r.storage_path && (r.media_size ?? 0) <= AUDIO_MAX_BYTES) {
    const { data: blob, error } = await admin.storage.from(CHAT_MEDIA_BUCKET).download(r.storage_path);
    if (error || !blob) throw error ?? new Error("audio_download_failed");
    const bytes = Buffer.from(await blob.arrayBuffer());
    const mime = (r.media_mime ?? "audio/ogg").split(";")[0]!.trim() || "audio/ogg";
    text = (await aiTranscribe({ bytes, mime }, requestId)).slice(0, 5000);
  }
  // файла нет (истёк, слишком большой) — пустая расшифровка: ИИ на это голосовое не отвечает и больше не пытается
  const { error } = await admin.from("chat_messages").update({ transcript: text }).eq("id", r.id).is("transcript", null);
  if (error) throw error;
  return "done";
}

const threadRow = z.object({
  id: z.uuid(),
  channel_id: z.uuid(),
  chat_type: z.string(),
  ai_paused_until: z.string().nullable(),
  ai_new_client: z.boolean(),
});

/** ИИ в этом чате не выключен и не на паузе; в режиме «только новым клиентам» — чат нового клиента, где сотрудник ещё не писал. */
function threadAllows(settings: Pick<AiSettings, "new_clients_only">, t: { ai_paused_until: string | null; ai_new_client: boolean }): boolean {
  if (isPaused(t.ai_paused_until)) return false;
  return !settings.new_clients_only || t.ai_new_client;
}

/**
 * Один чат: ответить ли и что. Всё, что запрещает ответ, проверяется до запроса к модели и ещё раз — перед отправкой
 * (пока модель думала, клиент мог дописать, а менеджер — ответить сам).
 */
export async function processAiThread(threadId: string, attempts: number, requestId: string): Promise<Step> {
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const settings = await loadSettings(admin);
  if (!settings?.enabled || !aiConfigured()) return DONE;

  const { data: t, error: tErr } = await admin.from("chat_threads").select("id, channel_id, chat_type, ai_paused_until, ai_new_client").eq("id", threadId).maybeSingle();
  if (tErr) throw tErr;
  const thread = threadRow.safeParse(t);
  if (!thread.success || thread.data.chat_type !== "whatsapp" || !threadAllows(settings, thread.data)) return DONE;

  const now = new Date();
  if (!scheduleAllows(settings.schedule as Schedule, now, await loadWorkHours(admin))) return DONE;

  // менеджер недавно писал сам (из CRM или с телефона) — ИИ не вмешивается
  if (settings.manager_pause_min > 0) {
    const { data: lastManager, error } = await admin
      .from("chat_messages")
      .select("msg_timestamp")
      .eq("thread_id", threadId)
      .eq("direction", "out")
      .in("origin", ["crm", "app_echo"])
      .is("duplicate_of", null)
      .order("msg_timestamp", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    const at = (lastManager as { msg_timestamp?: string } | null)?.msg_timestamp;
    if (at && now.getTime() - Date.parse(at) < settings.manager_pause_min * 60_000) return DONE;
  }

  let rows = await loadMessages(admin, threadId);
  let decision = decideBurst(rows.map(toAi), now);
  if (decision.action === "transcribe") {
    for (const id of decision.audioIds) {
      const row = rows.find((r) => r.id === id);
      if (!row) continue;
      if ((await transcribe(admin, row, requestId)) === "retry") return { retrySec: attempts < MAX_ATTEMPTS ? 15 : null };
    }
    rows = await loadMessages(admin, threadId);
    decision = decideBurst(rows.map(toAi), now);
  }
  if (decision.action === "skip") {
    if (decision.reason === "media") await recordRun(admin, { threadId, outcome: "skipped_media" });
    return DONE;
  }
  if (decision.action !== "reply") return DONE;

  const system = buildSystemPrompt({ instructions: settings.instructions, knowledge: await loadKnowledge(admin), handoffEnabled: settings.handoff_enabled, now });
  const turns = buildTurns(rows.map(toAi), now);
  if (!turns.length) return DONE;
  const res = await aiGenerate({ system, turns, json: true, maxOutputTokens: 2048, temperature: 0.4 }, requestId);
  const answer = parseReply(res.text);
  if (!answer.reply) {
    await recordRun(admin, { threadId, outcome: "no_answer", model: res.model, tokensIn: res.tokensIn, tokensOut: res.tokensOut });
    return DONE;
  }

  // перед отправкой: клиент не дописал, менеджер не ответил, ИИ в чате не выключили, ИИ всё ещё включён
  const recheck = decideBurst((await loadMessages(admin, threadId)).map(toAi), new Date());
  if (recheck.action !== "reply" || recheck.lastInboundId !== decision.lastInboundId) return DONE;
  const { data: t2 } = await admin.from("chat_threads").select("ai_paused_until, ai_new_client").eq("id", threadId).maybeSingle();
  const thread2 = threadRow.pick({ ai_paused_until: true, ai_new_client: true }).safeParse(t2);
  const settings2 = await loadSettings(admin);
  if (!thread2.success || !settings2?.enabled || !threadAllows(settings2, thread2.data)) return DONE;

  const sent = await sendAiText({ threadId, clientMsgId: derivedUuid(decision.lastInboundId, "ai-reply"), text: answer.reply }, requestId);
  if (sent.status === "failed") {
    await recordRun(admin, { threadId, outcome: "error", model: res.model, tokensIn: res.tokensIn, tokensOut: res.tokensOut, error: sent.error ?? "send_failed" });
    return DONE;
  }
  const handoff = answer.handoff && settings.handoff_enabled;
  if (handoff) {
    // ИИ передал диалог: молчит в этом чате сутки, чат снова «ждёт ответа» — его увидит менеджер
    const { error } = await admin.rpc("svc_set_thread_ai", { p_thread_id: threadId, p_paused_until: new Date(Date.now() + HANDOFF_PAUSE_MS).toISOString(), p_await: true });
    if (error) log.warn("ai_handoff_failed", { request_id: requestId, ...errorFields(error) });
  }
  await recordRun(admin, { threadId, outcome: handoff ? "handoff" : "replied", model: res.model, tokensIn: res.tokensIn, tokensOut: res.tokensOut });
  return DONE;
}

const jobRow = z.object({ job_thread_id: z.uuid(), job_due_at: z.string(), job_attempts: z.number().int() });

let running = false;
let again = false;

/** Взять подошедшие задачи и ответить. Один обработчик на процесс; повторный вызов во время работы — ещё один круг после. */
export async function runDueAiJobs(requestId: string = crypto.randomUUID()): Promise<{ processed: number }> {
  if (running) {
    again = true;
    return { processed: 0 };
  }
  running = true;
  let processed = 0;
  try {
    do {
      again = false;
      const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
      for (let round = 0; round < 10; round++) {
        const { data, error } = await admin.rpc("svc_ai_claim_jobs", { p_limit: 5 });
        if (error) {
          log.error("ai_claim_failed", { request_id: requestId, ...errorFields(error) });
          break;
        }
        const jobs = z.array(jobRow).parse(data ?? []);
        if (!jobs.length) break;
        for (const j of jobs) {
          let step: Step = DONE;
          try {
            step = await processAiThread(j.job_thread_id, j.job_attempts, requestId);
          } catch (err) {
            if (err instanceof AiError) {
              const retryable = err.kind === "quota" || err.kind === "unavailable" || err.kind === "timeout" || err.kind === "bad_response";
              const willRetry = retryable && j.job_attempts < MAX_ATTEMPTS;
              step = { retrySec: willRetry ? (err.kind === "quota" ? aiRetryAfterSec() : 30) : null };
              if (!willRetry) {
                await recordRun(admin, { threadId: j.job_thread_id, outcome: err.kind === "quota" || err.kind === "billing" ? "quota" : "error", model: aiModel(), error: AI_ERROR_TEXT[err.kind] });
              }
            } else {
              log.error("ai_job_failed", { request_id: requestId, ...errorFields(err) });
              step = { retrySec: j.job_attempts < MAX_ATTEMPTS ? 60 : null };
            }
          }
          const { error: finErr } = await admin.rpc("svc_ai_finish_job", { p_thread_id: j.job_thread_id, p_due_at: j.job_due_at, p_retry_sec: step.retrySec });
          if (finErr) log.error("ai_finish_failed", { request_id: requestId, ...errorFields(finErr) });
          processed += 1;
        }
      }
    } while (again);
  } finally {
    running = false;
  }
  return { processed };
}

// ── Быстрый запуск: таймер на срок каждой поставленной задачи (подстраховка — опрос раз в 20 секунд, instrumentation.ts) ──
// Каждое новое сообщение отодвигает срок своей задачи, поэтому таймер ставится на каждый срок, а не только на ближайший
// (иначе ранний таймер сработал бы до срока, а поздний — не был бы поставлен). Таймеры на одну и ту же секунду склеиваются.
const wakes = new Map<number, ReturnType<typeof setTimeout>>();

function wakeIn(ms: number) {
  const sec = Math.ceil((Date.now() + ms) / 1000);
  if (wakes.has(sec)) return;
  const t = setTimeout(() => {
    wakes.delete(sec);
    void runDueAiJobs().catch((err) => log.error("ai_wake_failed", errorFields(err)));
  }, sec * 1000 - Date.now());
  t.unref?.();
  wakes.set(sec, t);
}

/** Новые сообщения клиентов в этих чатах: поставить ответ ИИ в очередь (если ИИ включён и ключ задан). */
export async function enqueueAiReplies(threadIds: string[], requestId: string): Promise<void> {
  if (!threadIds.length || !aiConfigured()) return;
  const admin = createAdminClient({ actorId: null, actorKind: "system", requestId });
  const { data, error } = await admin.rpc("svc_ai_enqueue", { p_thread_ids: [...new Set(threadIds)], p_delay_sec: null });
  if (error) {
    log.error("ai_enqueue_failed", { request_id: requestId, ...errorFields(error) });
    return;
  }
  const delay = typeof data === "number" ? data : 0;
  if (delay > 0) wakeIn((delay + 1) * 1000);
}
