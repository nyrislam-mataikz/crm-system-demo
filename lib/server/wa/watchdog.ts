import "server-only";
import { toBizParts } from "@/lib/domain/dates";
import { isUndecryptable } from "@/lib/wa/health";
import { alertAdmins } from "../chat/admin-alert";
import { errorFields, log } from "../log";
import { waBridgeEnabled, waStatus } from "./client";

/** Рабочее время по Алматы, когда проверяем связь с WhatsApp. */
const WATCH_FROM_HOUR = 9;
const WATCH_TO_HOUR = 20;

// Самопроверка прямого подключения WhatsApp (из крона раз в 5 минут): в рабочее время мост должен быть подключён.
// Не подключён дольше 10 минут (или служба не отвечает) — руководителям уходит уведомление, раз в день.
// Подключён, но входящие не расшифровываются (так было 05–06.11.2026 из-за перехода WhatsApp на адреса lid) — тоже тревога.

const DOWN_MINUTES = 10;


export function describeDown(state: string | null): string {
  switch (state) {
    case null:
      return "Служба WhatsApp на сервере не отвечает — нужен разработчик.";
    case "qr":
    case "logged_out":
      return "CRM отключена от WhatsApp: откройте Управление → WhatsApp и отсканируйте QR-код с телефона компании.";
    case "replaced":
      return "Сессию WhatsApp занял кто-то другой. Откройте Управление → WhatsApp и нажмите «Переподключить».";
    default:
      return "Нет связи с WhatsApp. Проверьте, что телефон компании включён и в сети, затем Управление → WhatsApp → «Переподключить».";
  }
}

export async function waWatchdog(requestId: string): Promise<"ok" | "down" | "alerted" | "skipped"> {
  if (!waBridgeEnabled()) return "skipped";
  const hour = Number(toBizParts(new Date()).time.slice(0, 2));
  if (hour < WATCH_FROM_HOUR || hour >= WATCH_TO_HOUR) return "skipped";
  try {
    const s = await waStatus();
    if (s?.state === "open" && isUndecryptable(s.decrypt)) {
      await alertAdmins(
        {
          kind: "wa_undecryptable",
          title: "WhatsApp: сообщения клиентов не доходят",
          body: "CRM подключена к WhatsApp, но не может прочитать входящие сообщения. Нужен разработчик; возможно, придётся заново отсканировать QR-код в Управление → WhatsApp.",
          link: "/admin/whatsapp",
        },
        requestId,
      );
      log.warn("wa_watchdog_undecryptable", { request_id: requestId, failed_1h: s.decrypt?.failed1h ?? 0 });
      return "alerted";
    }
    if (s?.state === "open") return "ok";
    // только что оборвалось — мост сам переподключится; тревога, если не вышло за DOWN_MINUTES
    const since = s?.lastDisconnect?.at ?? s?.qrAt ?? null;
    if (s && since && Date.now() - Date.parse(since) < DOWN_MINUTES * 60_000) return "down";
    if (s && !since && s.state !== "logged_out") return "down";
    await alertAdmins({ kind: "wa_down", title: "WhatsApp отключён от CRM", body: describeDown(s?.state ?? null), link: "/admin/whatsapp" }, requestId);
    log.warn("wa_watchdog_alerted", { request_id: requestId, state: s?.state ?? null });
    return "alerted";
  } catch (err) {
    log.error("wa_watchdog_error", { request_id: requestId, ...errorFields(err) });
    return "down";
  }
}
