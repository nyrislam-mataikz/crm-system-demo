import "server-only";
import { z } from "zod";
import type { SessionUser } from "../auth";
import { AppError, mapDbError } from "../errors";
import { log } from "../log";
import { createAdminClient } from "../supabase/admin";
import { sipuniCall } from "../sipuni/api";

// Звонок из CRM через Sipuni («обратный звонок»): АТС сначала звонит на телефон или приложение менеджера (его внутренний
// номер), он берёт трубку — АТС набирает клиента. Заказ записывается до запроса: событие АТС найдёт его и привяжет звонок
// к сделке, из которой звонили.

const requestRow = z.object({ request_id: z.uuid(), ext: z.string() });

/** Ответ Sipuni на заказ звонка: {"success":true,"id":…} (формат описан не полностью — разбираем осторожно). */
function parseOrder(body: string): { success: boolean; orderId: string | null; code: string | null } {
  try {
    const j = JSON.parse(body) as { success?: unknown; result?: unknown; id?: unknown; message?: unknown; error?: unknown };
    const success = j.success === true || j.success === "true" || j.result === "success";
    const id = typeof j.id === "string" || typeof j.id === "number" ? String(j.id).slice(0, 64) : null;
    const err = typeof j.error === "string" ? j.error : typeof j.message === "string" ? j.message : null;
    return { success, orderId: id, code: err ? err.replace(/[^\w.-]/g, "_").slice(0, 64) : null };
  } catch {
    return { success: false, orderId: null, code: "bad_response" };
  }
}

export async function startCall(user: SessionUser, input: { phone: string; dealId: string | null }, requestId: string): Promise<{ message: string }> {
  const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
  const { data, error } = await admin.rpc("svc_request_call", { p_actor: user.id, p_phone: input.phone, p_deal_id: input.dealId });
  if (error) throw mapDbError(error); // нет внутреннего номера → понятный текст
  const req = requestRow.parse(data);

  const res = await sipuniCall({
    op: "call_number",
    path: "callback/call_number",
    // порядок — как в подписи по документации: antiaon, phone, reverse, sipnumber, user
    params: [
      ["antiaon", "0"],
      ["phone", input.phone.replace(/^\+/, "")],
      ["reverse", "0"],
      ["sipnumber", req.ext],
    ],
  });
  const order = res.ok ? parseOrder(res.body) : null;
  const ok = Boolean(order?.success);
  await admin.rpc("svc_finish_call_request", {
    p_id: req.request_id,
    p_ok: ok,
    p_order_id: order?.orderId ?? null,
    p_error_code: ok ? null : (order?.code ?? (res.ok ? "rejected" : res.notConfigured ? "not_configured" : res.timeout ? "timeout" : `http_${res.status}`)),
  });
  if (!ok) {
    if (!res.ok && res.notConfigured) throw new AppError("guard", "Телефония не подключена на сервере. Сообщите руководителю.");
    log.warn("sipuni_call_rejected", { request_id: requestId, status: res.status });
    throw new AppError("guard", res.ok ? "Sipuni не принял звонок — проверьте внутренний номер и баланс." : "Sipuni не ответил — попробуйте ещё раз.");
  }
  return { message: "Sipuni звонит на ваш телефон — возьмите трубку, и вас соединят с клиентом." };
}
