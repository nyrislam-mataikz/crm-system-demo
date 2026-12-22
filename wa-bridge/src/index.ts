// первым: до Baileys и libsignal — чтобы ключи шифрования не попадали в журнал сервера
import "./quiet-signal.ts";
import pino from "pino";
import { cfg } from "./config.ts";
import { startHttp } from "./http.ts";
import { errorFields, log } from "./log.ts";
import { Media } from "./media.ts";
import { Outbox, type OutboxEvent } from "./outbox.ts";
import { Store } from "./store.ts";
import { WaBridge } from "./wa.ts";

// Мост WhatsApp ⇄ DEMO CRM. Запуск: node src/index.ts (systemd: demo-wa.service).

// Входящее, которое библиотека не смогла расшифровать, видно только по её журналу («failed to decrypt message»):
// считаем такие записи — мост может быть «подключён», но не читать сообщения (так было 05–06.11.2026).
let onDecryptFailure: () => void = () => undefined;
const logger = pino({
  level: process.env.WA_LOG_LEVEL ?? "warn",
  hooks: {
    logMethod(args, method) {
      if (args.some((a) => a === "failed to decrypt message")) onDecryptFailure();
      return method.apply(this, args);
    },
  },
});

async function postToCrm(batch: OutboxEvent): Promise<"ok" | "retry" | "drop"> {
  // канал — в каждом пакете: по нему CRM привязывает сообщения (после перезапуска очередь может начинаться с сообщений)
  const channel = batch.channel ?? bridge.channelInfo();
  if (!channel && (batch.messages?.length || batch.statuses?.length)) {
    log.warn("crm_post_without_channel");
    return "retry";
  }
  let res: Response;
  try {
    res = await fetch(`${cfg.crmOrigin}/api/webhooks/wa`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...batch, ...(channel ? { channel } : {}) }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (err) {
    log.warn("crm_unreachable", errorFields(err));
    return "retry";
  }
  await res.arrayBuffer().catch(() => undefined);
  if (res.ok) return "ok";
  if (res.status === 400 || res.status === 404 || res.status === 413) {
    // CRM не понимает пакет — повтор не поможет; содержимое остаётся в outbox.jsonl для разбора
    log.error("crm_rejected", { status: res.status, messages: batch.messages?.length ?? 0, statuses: batch.statuses?.length ?? 0 });
    return "drop";
  }
  log.warn("crm_retry", { status: res.status });
  return "retry";
}

const store = new Store(cfg.stateDir);
const outbox = new Outbox(cfg.stateDir, postToCrm);
const bridge = new WaBridge(store, outbox, logger);
onDecryptFailure = () => bridge.noteDecryptFailure();
const media = new Media(store, () => bridge.socket, logger, cfg.maxFileBytes);

startHttp(bridge, media, outbox);
outbox.kick(1000);
bridge.start().catch((err) => {
  log.error("start_failed", errorFields(err));
  process.exit(1);
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    log.info("stopping", { signal: sig });
    bridge.stop();
    setTimeout(() => process.exit(0), 500).unref();
  });
}
process.on("unhandledRejection", (err) => log.error("unhandled_rejection", errorFields(err)));
process.on("uncaughtException", (err) => {
  log.error("uncaught_exception", errorFields(err));
  process.exit(1);
});
