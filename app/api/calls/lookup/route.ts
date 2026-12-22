import { normalizePhone } from "@/lib/domain/phone";
import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { lookupCaller } from "@/lib/server/dal/calls";
import { getRequestId } from "@/lib/server/request";

// Клиент по номеру телефона — для окна звонилки (входящий и исходящий). Только чтение, права сотрудника.

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager"]);
    const raw = new URL(req.url).searchParams.get("phone") ?? "";
    const phone = raw.length <= 40 ? normalizePhone(raw) : null;
    return jsonNoStore({ phone, caller: phone ? await lookupCaller(user, phone) : null });
  } catch (err) {
    return apiError(err, requestId, "calls.lookup");
  }
}
