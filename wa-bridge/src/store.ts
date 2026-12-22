import { BufferJSON, type WAMessage } from "@whiskeysockets/baileys";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { msgUuid } from "./ids.ts";

// Память моста на диске (stateDir, только владелец):
//  • messages.jsonl — последние сообщения как есть (нужны, чтобы скачать файл по запросу CRM, процитировать
//    сообщение в ответе и повторно отдать сообщение, если телефон собеседника его переспросит);
//  • meta.json — соответствия lid → номер и id сообщений, отправленных из CRM.
// Это не хранилище переписки: переписка живёт в базе CRM. Старое отсюда вычищается само.

const KEEP_DAYS = 60;
const KEEP_MAX = 20000;
const SENT_MAX = 5000;

type Meta = { lids: Record<string, string>; sent: string[] };

function tsOf(m: WAMessage): number {
  const t = m.messageTimestamp as number | { low: number; high: number; toNumber?: () => number } | null | undefined;
  if (typeof t === "number") return t;
  if (t && typeof t === "object") return typeof t.toNumber === "function" ? t.toNumber() : t.high * 4294967296 + (t.low >>> 0);
  return 0;
}

export class Store {
  private readonly messages = new Map<string, WAMessage>();
  private readonly byUuid = new Map<string, string>();
  private readonly meta: Meta = { lids: {}, sent: [] };
  private readonly sentSet = new Set<string>();
  private readonly msgFile: string;
  private readonly metaFile: string;
  private lines = 0;
  private metaTimer: NodeJS.Timeout | null = null;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.msgFile = join(dir, "messages.jsonl");
    this.metaFile = join(dir, "meta.json");
    this.load();
  }

  private load(): void {
    if (existsSync(this.metaFile)) {
      try {
        const m = JSON.parse(readFileSync(this.metaFile, "utf8")) as Partial<Meta>;
        if (m.lids && typeof m.lids === "object") Object.assign(this.meta.lids, m.lids);
        if (Array.isArray(m.sent)) for (const id of m.sent) if (typeof id === "string") this.markSent(id, false);
      } catch {
        // повреждённый файл — начинаем с пустого
      }
    }
    if (existsSync(this.msgFile)) {
      const cutoff = Date.now() / 1000 - KEEP_DAYS * 86400;
      for (const line of readFileSync(this.msgFile, "utf8").split("\n")) {
        if (!line) continue;
        try {
          const m = JSON.parse(line, BufferJSON.reviver) as WAMessage;
          if (m?.key?.id && tsOf(m) >= cutoff) this.remember(m);
        } catch {
          // битая строка — пропускаем
        }
      }
      this.compact();
    }
  }

  private remember(m: WAMessage): void {
    const id = m.key.id!;
    this.messages.set(id, m);
    this.byUuid.set(msgUuid(id), id);
  }

  /** Переписать файл: только то, что в памяти (не старше KEEP_DAYS, не больше KEEP_MAX). */
  private compact(): void {
    const all = [...this.messages.values()].sort((a, b) => tsOf(a) - tsOf(b));
    const keep = all.slice(-KEEP_MAX);
    if (keep.length < all.length) {
      this.messages.clear();
      this.byUuid.clear();
      for (const m of keep) this.remember(m);
    }
    const tmp = `${this.msgFile}.tmp`;
    writeFileSync(tmp, keep.map((m) => JSON.stringify(m, BufferJSON.replacer)).join("\n") + (keep.length ? "\n" : ""), { mode: 0o600 });
    renameSync(tmp, this.msgFile);
    this.lines = keep.length;
  }

  put(m: WAMessage): void {
    if (!m.key?.id) return;
    this.remember(m);
    appendFileSync(this.msgFile, JSON.stringify(m, BufferJSON.replacer) + "\n", { mode: 0o600 });
    this.lines += 1;
    if (this.lines > KEEP_MAX * 2) this.compact();
  }

  get(waId: string): WAMessage | undefined {
    return this.messages.get(waId);
  }

  getByUuid(uuid: string): WAMessage | undefined {
    const id = this.byUuid.get(uuid);
    return id ? this.messages.get(id) : undefined;
  }

  get size(): number {
    return this.messages.size;
  }

  // ── lid → номер ──

  resolveLid(lid: string): string | null {
    return this.meta.lids[lid] ?? null;
  }

  setLid(lid: string, phone: string): boolean {
    if (this.meta.lids[lid] === phone) return false;
    this.meta.lids[lid] = phone;
    this.saveMetaSoon();
    return true;
  }

  // ── отправленные из CRM ──

  markSent(waId: string, persist = true): void {
    if (this.sentSet.has(waId)) return;
    this.sentSet.add(waId);
    this.meta.sent.push(waId);
    if (this.meta.sent.length > SENT_MAX) {
      const drop = this.meta.sent.splice(0, this.meta.sent.length - SENT_MAX);
      for (const id of drop) this.sentSet.delete(id);
    }
    if (persist) this.saveMetaSoon();
  }

  isSent(waId: string): boolean {
    return this.sentSet.has(waId);
  }

  private saveMetaSoon(): void {
    if (this.metaTimer) return;
    this.metaTimer = setTimeout(() => {
      this.metaTimer = null;
      const tmp = `${this.metaFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.meta), { mode: 0o600 });
      renameSync(tmp, this.metaFile);
    }, 1000);
    this.metaTimer.unref();
  }
}
