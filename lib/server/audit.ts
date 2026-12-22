import "server-only";
import { errorFields, log } from "./log";
import { createAdminClient, type ActorKind } from "./supabase/admin";

// Явные события безопасности. Изменения данных в таблицах пишут триггеры Postgres сами.
export type AuditAction =
  | "auth.login_succeeded"
  | "auth.login_failed"
  | "auth.logout"
  | "auth.rate_limited"
  | "auth.mfa_enrolled"
  | "auth.mfa_verified"
  | "auth.mfa_failed"
  | "auth.password_changed"
  | "auth.signed_out_everywhere"
  | "user.created"
  | "user.role_changed"
  | "user.team_changed"
  | "user.reverse_payments_changed"
  | "user.pipeline_access_changed"
  | "user.deactivated"
  | "user.reactivated"
  | "user.password_reset"
  | "deals.transferred"
  | "deals.bulk_reassigned"
  | "deals.bulk_moved"
  | "deals.bulk_tasks"
  | "team.group_created"
  | "team.group_updated"
  | "team.group_archived"
  | "telegram.linked"
  | "telegram.unlinked"
  | "data.exported"
  | "authz.denied"
  | "telephony.webhook_url_revealed"
  | "telephony.sip_line_saved"
  | "telephony.sip_line_removed"
  | "site.webhook_url_revealed"
  | "chat.ai_toggled";

export type AuditEvent = {
  action: AuditAction;
  actorId: string | null;
  actorKind?: ActorKind;
  table?: string;
  recordId?: string;
  meta?: Record<string, string | number | boolean | null>;
  ip?: string | null;
  userAgent?: string | null;
  requestId: string;
};

/** Запись в журнал не должна ломать основное действие, но её сбой обязательно виден в логах. */
export async function auditEvent(e: AuditEvent): Promise<void> {
  try {
    const admin = createAdminClient({ actorId: e.actorId, actorKind: e.actorKind ?? "user", requestId: e.requestId });
    const { error } = await admin.rpc("svc_audit_event", {
      p_action: e.action,
      p_actor_id: e.actorId,
      p_actor_kind: e.actorKind ?? "user",
      p_table: e.table ?? null,
      p_record_id: e.recordId ?? null,
      p_meta: e.meta ?? {},
      p_ip: e.ip ?? null,
      p_user_agent: e.userAgent ?? null,
      p_request_id: e.requestId,
    });
    if (error) log.error("audit_write_failed", { action: e.action, request_id: e.requestId, ...errorFields(error) });
  } catch (err) {
    log.error("audit_write_failed", { action: e.action, request_id: e.requestId, ...errorFields(err) });
  }
}
