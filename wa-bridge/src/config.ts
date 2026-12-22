// Настройки службы — из окружения (/etc/demo-crm/env, тот же файл, что у CRM). Секрет один на обе стороны:
// CRM с ним ходит в мост, мост с ним — в CRM.

function int(name: string, fallback: number, min: number, max: number): number {
  const v = Number(process.env[name] ?? "");
  return Number.isInteger(v) && v >= min && v <= max ? v : fallback;
}

function origin(name: string, fallback: string | null): string | null {
  const raw = (process.env[name] ?? "").trim();
  if (!raw) return fallback;
  try {
    return new URL(raw).origin;
  } catch {
    return fallback;
  }
}

const secret = process.env.WA_BRIDGE_SECRET ?? "";
if (!/^[A-Za-z0-9_-]{32,128}$/.test(secret)) {
  process.stderr.write("WA_BRIDGE_SECRET не задан (случайная строка от 32 символов) — служба не запускается\n");
  process.exit(2);
}

const port = int("WA_BRIDGE_PORT", 3400, 1024, 65535);

export const cfg = {
  secret,
  host: "127.0.0.1",
  port,
  /** Где лежат ключи сессии WhatsApp, журнал сообщений и очередь в CRM. Только этот пользователь. */
  stateDir: process.env.WA_STATE_DIR || "/var/lib/demo/wa",
  /** Куда отдавать события: CRM на этом же сервере. */
  crmOrigin: origin("CRM_ORIGIN", "http://127.0.0.1:3000")!,
  /** Как CRM видит мост (адреса файлов в сообщениях). */
  selfOrigin: origin("WA_BRIDGE_URL", `http://127.0.0.1:${port}`)!,
  /** Откуда можно забирать файлы для отправки клиенту (хранилище CRM). */
  fileOrigins: [origin("SUPABASE_PUBLIC_URL", null), origin("SUPABASE_URL", null)].filter((o): o is string => o !== null),
  /** Сколько дней переписки подтянуть при первом подключении. */
  historyDays: int("WA_HISTORY_DAYS", 90, 0, 3650),
  /**
   * Сообщения истории новее этого момента приходят в CRM как обычные новые (заявки, «ждёт ответа»), а не тихо:
   * после сбоя, когда входящие не доходили, менеджеры должны увидеть пропущенных клиентов. Пусто — вся история тихо.
   */
  historyLiveSince: (() => {
    const t = Date.parse(process.env.WA_HISTORY_LIVE_SINCE ?? "");
    return Number.isFinite(t) && t > Date.parse("2026-01-01T00:00:00Z") ? t / 1000 : null;
  })(),
  /** Как устройство называется в списке «Связанные устройства» на телефоне. */
  deviceName: (process.env.WA_DEVICE_NAME ?? "DEMO CRM").slice(0, 40),
  /** Наибольший файл, который отдаём в CRM и принимаем от неё. */
  maxFileBytes: 26 * 1024 * 1024,
};
