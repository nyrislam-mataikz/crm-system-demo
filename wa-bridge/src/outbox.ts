import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorFields, log } from "./log.ts";
import type { BridgeMessage } from "./map.ts";

// Очередь событий в CRM. Каждое событие сначала пишется на диск (outbox.jsonl), потом отправляется —
// по порядку, пачками. CRM недоступна (перезапуск при выкладке) — очередь ждёт и повторяет; ничего не теряется.
// outbox.pos — сколько строк уже доставлено.

export type BridgeStatus = { id: string; status: "sent" | "delivered" | "read" | "failed"; at: string; error_code?: string };
export type BridgeChannel = { external_id: string; plain_id: string; state: string; name?: string };
export type OutboxEvent = { messages?: BridgeMessage[]; statuses?: BridgeStatus[]; channel?: BridgeChannel };

const BATCH = 100;
const COMPACT_AFTER = 2000;

export class Outbox {
  private pending: string[] = [];
  private pos = 0;
  private flushing = false;
  private timer: NodeJS.Timeout | null = null;
  private backoffMs = 0;
  lastDeliveredAt: Date | null = null;
  lastError: string | null = null;
  private readonly file: string;
  private readonly posFile: string;

  private readonly post: (batch: OutboxEvent) => Promise<"ok" | "retry" | "drop">;

  constructor(dir: string, post: (batch: OutboxEvent) => Promise<"ok" | "retry" | "drop">) {
    this.post = post;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, "outbox.jsonl");
    this.posFile = join(dir, "outbox.pos");
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    const lines = readFileSync(this.file, "utf8").split("\n").filter(Boolean);
    const pos = existsSync(this.posFile) ? Number(readFileSync(this.posFile, "utf8").trim()) : 0;
    this.pos = Number.isInteger(pos) && pos >= 0 && pos <= lines.length ? pos : 0;
    this.pending = lines.slice(this.pos);
    if (this.pending.length) log.info("outbox_restored", { pending: this.pending.length });
    this.compactIfIdle(lines.length);
  }

  get length(): number {
    return this.pending.length;
  }

  push(ev: OutboxEvent): void {
    const line = JSON.stringify(ev);
    appendFileSync(this.file, line + "\n", { mode: 0o600 });
    this.pending.push(line);
    this.kick(0);
  }

  kick(delayMs: number): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delayMs);
  }

  private async flush(): Promise<void> {
    if (this.flushing || !this.pending.length) return;
    this.flushing = true;
    try {
      while (this.pending.length) {
        const chunk = this.pending.slice(0, BATCH);
        const batch: OutboxEvent = {};
        for (const line of chunk) {
          const ev = JSON.parse(line) as OutboxEvent;
          if (ev.channel) batch.channel = ev.channel;
          if (ev.messages?.length) (batch.messages ??= []).push(...ev.messages);
          if (ev.statuses?.length) (batch.statuses ??= []).push(...ev.statuses);
        }
        let result: "ok" | "retry" | "drop";
        try {
          result = await this.post(batch);
        } catch (err) {
          log.warn("outbox_post_failed", errorFields(err));
          result = "retry";
        }
        if (result === "retry") {
          this.backoffMs = Math.min(this.backoffMs ? this.backoffMs * 2 : 2000, 60_000);
          this.lastError = `retry in ${this.backoffMs} ms`;
          this.kick(this.backoffMs);
          return;
        }
        this.backoffMs = 0;
        this.lastError = null;
        this.pending.splice(0, chunk.length);
        this.pos += chunk.length;
        writeFileSync(this.posFile, String(this.pos), { mode: 0o600 });
        if (result === "ok") this.lastDeliveredAt = new Date();
      }
      this.compactIfIdle(this.pos);
    } finally {
      this.flushing = false;
    }
  }

  /** Всё доставлено и накопилось много — начать файл заново. */
  private compactIfIdle(totalLines: number): void {
    if (this.pending.length || totalLines < COMPACT_AFTER) return;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, "", { mode: 0o600 });
    renameSync(tmp, this.file);
    this.pos = 0;
    writeFileSync(this.posFile, "0", { mode: 0o600 });
  }
}
