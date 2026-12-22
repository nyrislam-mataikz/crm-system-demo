import "server-only";
import { z } from "zod";
import { normalizeSipuniEvent, type SipuniEvent } from "@/lib/sipuni/events";
import { sipuniConfig } from "../env";
import { errorFields, log } from "../log";
import { createAdminClient } from "../supabase/admin";

// Событие АТС → журнал звонков (одна транзакция в базе). Повтор события отсекается ключом.

const ingestResult = z.object({
  status: z.enum(["created", "updated", "duplicate", "ignored"]),
  call_id: z.uuid().optional(),
  deal_created: z.boolean().optional(),
  ended: z.boolean().optional(),
  result: z.string().nullable().optional(),
  recording_pending: z.boolean().optional(),
});

export type CallEventOutcome = { ok: boolean; status?: string; recordingCallId?: string };

export async function processSipuniEvent(e: SipuniEvent, requestId: string): Promise<CallEventOutcome> {
  const cfg = sipuniConfig();
  const admin = createAdminClient({ actorId: null, actorKind: "webhook", requestId });
  const ingest = normalizeSipuniEvent(e, cfg.user);
  try {
    const { data, error } = await admin.rpc("svc_ingest_call_event", { p_ev: ingest });
    if (error) throw error;
    const r = ingestResult.parse(data);
    if (r.deal_created) log.info("call_new_lead", { request_id: requestId });
    return {
      ok: true,
      status: r.status,
      // запись разговора — после ответа АТС (не успеем — докачает крон)
      recordingCallId: r.ended && r.recording_pending && r.call_id ? r.call_id : undefined,
    };
  } catch (err) {
    log.error("call_event_failed", { request_id: requestId, event: ingest.event, ...errorFields(err) });
    return { ok: false };
  }
}
