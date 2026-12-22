import { apiError, jsonNoStore } from "@/lib/server/api";
import { requireActor } from "@/lib/server/auth";
import { getRequestId } from "@/lib/server/request";
import { waBridgeEnabled, waStatus } from "@/lib/server/wa/client";

// Состояние прямого подключения WhatsApp (и QR-код, пока не отсканирован) — для страницы «WhatsApp».
// Только руководитель с подтверждённым входом; только чтение.

export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = await getRequestId();
  try {
    await requireActor(["admin"]);
    const status = waBridgeEnabled() ? await waStatus() : null;
    return jsonNoStore({ enabled: waBridgeEnabled(), status, serverTime: new Date().toISOString() });
  } catch (err) {
    return apiError(err, requestId, "admin.wa.status");
  }
}
