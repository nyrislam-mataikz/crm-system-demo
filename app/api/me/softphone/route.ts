import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { getRequestId } from "@/lib/server/request";
import { softphoneConfig } from "@/lib/server/softphone";

// Доступ звонилки для самого сотрудника: адрес шлюза и его SIP-пароль (выводится из секрета сервера, нигде не хранится).
// Только после входа в CRM, только для руководителя и менеджера, без кэширования.

export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = await getRequestId();
  try {
    const user = await requireActor(["admin", "manager"]);
    return jsonNoStore(await softphoneConfig(user, requestId));
  } catch (err) {
    return apiError(err, requestId, "me.softphone");
  }
}
