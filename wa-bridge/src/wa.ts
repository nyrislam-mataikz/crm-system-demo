import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  WAMessageStubType,
  type AnyMessageContent,
  type Contact,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "pino";
import QRCode from "qrcode";
import { cfg } from "./config.ts";
import { asJid, callUuid, channelUuid, lidUser, mediaToken, msgUuid, phoneFromJid } from "./ids.ts";
import { errorFields, log } from "./log.ts";
import { mapMessage, mapMissedCall, mapStatus, type BridgeMessage } from "./map.ts";
import type { BridgeChannel, BridgeStatus, Outbox } from "./outbox.ts";
import type { Store } from "./store.ts";

// Подключение к WhatsApp (Baileys) — как ещё одно «связанное устройство» телефона компании.
// Состояния: starting → qr (ждём, пока отсканируют) → open; обрывы связи переподключаются сами; выход из
// WhatsApp на телефоне → ключи стираются, снова qr. Всё, что приходит, уходит в очередь к CRM (Outbox).

/**
 * Версия WhatsApp Web для подключения. WhatsApp отказывает (код 405) устаревшей версии: 01.12 с 05:18 мост
 * подключался с номером из файла Baileys на GitHub (2.3000.1043857760), а WhatsApp уже требовал 2.3000.1056643362 —
 * четыре часа без сообщений. Поэтому номер берём у самого WhatsApp (web.whatsapp.com/sw.js), файл Baileys — запасной.
 */
async function currentWaVersion(): Promise<[number, number, number] | undefined> {
  try {
    const web = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10_000) });
    if (web.isLatest) return web.version;
    log.warn("wa_version_web_failed", { error: web.error instanceof Error ? web.error.message : "no client_revision" });
  } catch (err) {
    log.warn("wa_version_web_failed", errorFields(err));
  }
  try {
    return (await fetchLatestBaileysVersion()).version;
  } catch {
    return undefined;
  }
}

export type BridgeState = "starting" | "qr" | "connecting" | "open" | "closed" | "logged_out" | "replaced";

export type BridgeErrorCode = "not_connected" | "bad_contact" | "bad_request" | "file_rejected" | "send_failed";

export class BridgeError extends Error {
  readonly code: BridgeErrorCode;

  constructor(code: BridgeErrorCode, message: string) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
  }
}

export type SendRequest = {
  chat_id: string;
  type: "text" | "image" | "video" | "audio" | "document";
  text?: string;
  media?: { url: string; mime: string; filename?: string | null };
  quoted_id?: string | null;
};

type Me = { phone: string; name: string | null };

const PENDING_LID_MAX = 500;
const DISCONNECTED_NOTICE_MS = 60_000;

export class WaBridge {
  private sock: WASocket | null = null;
  state: BridgeState = "starting";
  qrPng: string | null = null;
  qrAt: Date | null = null;
  me: Me | null = null;
  connectedAt: Date | null = null;
  lastEventAt: Date | null = null;
  lastDisconnect: { code: number | null; at: Date } | null = null;
  history = { messages: 0, batches: 0, done: false };
  private stopping = false;
  private attempt = 0;
  private restartTimer: NodeJS.Timeout | null = null;
  private disconnectedTimer: NodeJS.Timeout | null = null;
  private lastChannelState: string | null = null;
  private readonly pendingLid = new Map<string, WAMessage[]>();
  private decryptFailed: number[] = [];
  private decryptOk: number[] = [];
  private readonly onWhatsAppCache = new Map<string, { exists: boolean; at: number }>();

  private readonly store: Store;
  private readonly outbox: Outbox;
  private readonly logger: Logger;

  constructor(store: Store, outbox: Outbox, logger: Logger) {
    this.store = store;
    this.outbox = outbox;
    this.logger = logger;
  }

  get socket(): WASocket | null {
    return this.sock;
  }

  private get authDir(): string {
    return join(cfg.stateDir, "auth");
  }

  async start(): Promise<void> {
    if (this.stopping) return;
    this.restartTimer = null;
    // eslint-disable-next-line react-hooks/rules-of-hooks -- это не React-хук, так называется функция Baileys
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
    const version = await currentWaVersion();
    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, this.logger) },
      logger: this.logger,
      browser: Browsers.ubuntu(cfg.deviceName),
      markOnlineOnConnect: false,
      syncFullHistory: cfg.historyDays > 0,
      generateHighQualityLinkPreview: false,
      getMessage: async (key) => (key.id ? this.store.get(key.id)?.message ?? undefined : undefined),
    });
    this.sock = sock;
    this.state = "connecting";

    sock.ev.on("creds.update", () => void saveCreds().catch((err) => log.error("creds_save_failed", errorFields(err))));
    sock.ev.on("connection.update", (u) => void this.onConnection(u, sock));
    sock.ev.on("messaging-history.set", (h) => this.onHistory(h));
    sock.ev.on("messages.upsert", ({ messages, type }) => this.onMessages(messages, type === "append" ? "append" : "live"));
    sock.ev.on("messages.update", (updates) => this.onStatuses(updates));
    sock.ev.on("contacts.upsert", (contacts) => this.onContacts(contacts));
    sock.ev.on("contacts.update", (contacts) => this.onContacts(contacts));
    // Baileys 7: соответствие «анонимный id (lid) → номер» приходит отдельным событием
    sock.ev.on("lid-mapping.update", (m) => {
      const lid = asJid(m.lid, "lid");
      const pn = asJid(m.pn, "s.whatsapp.net");
      if (lid && pn) this.learnLid(lid, pn);
    });
    sock.ev.on("call", (calls) => this.onCalls(calls));
  }

  private async onConnection(u: Partial<{ connection: string; qr: string; lastDisconnect: { error: unknown } ; isNewLogin: boolean }>, sock: WASocket): Promise<void> {
    if (sock !== this.sock) return; // событие старого сокета
    if (u.qr) {
      this.state = "qr";
      this.qrAt = new Date();
      try {
        this.qrPng = await QRCode.toDataURL(u.qr, { margin: 1, width: 320 });
      } catch (err) {
        log.error("qr_render_failed", errorFields(err));
      }
      log.info("qr_ready");
    }
    if (u.connection === "open") {
      this.state = "open";
      this.qrPng = null;
      this.attempt = 0;
      this.connectedAt = new Date();
      this.lastEventAt = new Date();
      const phone = phoneFromJid(sock.user?.id);
      if (phone) this.me = { phone, name: sock.user?.name ?? null };
      if (this.disconnectedTimer) {
        clearTimeout(this.disconnectedTimer);
        this.disconnectedTimer = null;
      }
      log.info("connected", { new_login: u.isNewLogin === true, store: this.store.size });
      this.pushChannel("active");
    }
    if (u.connection === "close") {
      const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode ?? null;
      this.lastDisconnect = { code, at: new Date() };
      this.sock = null;
      log.warn("disconnected", { code, state: this.state });
      if (this.stopping) return;
      if (code === DisconnectReason.loggedOut) {
        // телефон отвязал устройство: ключи больше не действуют — заново по QR (номер помним, чтобы сообщить CRM)
        rmSync(this.authDir, { recursive: true, force: true });
        this.state = "logged_out";
        this.pushChannel("qr");
        this.scheduleRestart(2000);
        return;
      }
      if (code === DisconnectReason.connectionReplaced) {
        this.state = "replaced";
        this.scheduleRestart(30_000);
      } else if (code === DisconnectReason.restartRequired) {
        this.state = "connecting";
        this.scheduleRestart(500);
      } else {
        this.state = "closed";
        this.attempt += 1;
        this.scheduleRestart(Math.min(3000 * 2 ** Math.min(this.attempt - 1, 5), 60_000));
      }
      if (!this.disconnectedTimer) {
        this.disconnectedTimer = setTimeout(() => {
          this.disconnectedTimer = null;
          if (this.state !== "open") this.pushChannel("disconnected");
        }, DISCONNECTED_NOTICE_MS);
      }
    }
  }

  private scheduleRestart(delayMs: number): void {
    if (this.restartTimer || this.stopping) return;
    this.restartTimer = setTimeout(() => void this.start().catch((err) => log.error("start_failed", errorFields(err))), delayMs);
  }

  /** Канал CRM для этого номера: id считается из номера, состояние — текущее. */
  channelInfo(): BridgeChannel | null {
    if (!this.me) return null;
    const state = this.lastChannelState ?? (this.state === "open" ? "active" : "disconnected");
    return { external_id: channelUuid(this.me.phone), plain_id: this.me.phone, state, name: this.me.name ?? undefined };
  }

  private pushChannel(state: "active" | "qr" | "disconnected"): void {
    if (!this.me) return;
    if (this.lastChannelState === state) return;
    this.lastChannelState = state;
    this.outbox.push({ channel: this.channelInfo()! });
  }

  // ── приём ──

  private mapOpts(history: boolean) {
    return {
      resolveLid: (lid: string) => this.store.resolveLid(lid),
      mediaUrl: (uuid: string) => `${cfg.selfOrigin}/media/${uuid}?t=${mediaToken(cfg.secret, uuid)}`,
      isOwn: (waId: string) => this.store.isSent(waId),
      history,
    };
  }

  private onHistory(h: { messages: WAMessage[]; contacts: Contact[]; lidPnMappings?: { lid: string; pn: string }[]; isLatest?: boolean; progress?: number | null }): void {
    this.onContacts(h.contacts);
    // Baileys 7: соответствия lid → номер приходят вместе с историей — до разбора сообщений
    for (const m of h.lidPnMappings ?? []) {
      const lid = asJid(m.lid, "lid");
      const pn = asJid(m.pn, "s.whatsapp.net");
      if (lid && pn) this.learnLid(lid, pn);
    }
    const cutoff = Date.now() / 1000 - cfg.historyDays * 86400;
    const out: BridgeMessage[] = [];
    // почему сообщения истории не взяты — в журнал (23.11: при привязке пришло 15 тыс., не взято ни одного, причины не видно)
    const skipped: Record<string, number> = {};
    const skip = (reason: string) => {
      skipped[reason] = (skipped[reason] ?? 0) + 1;
    };
    for (const m of h.messages) {
      const ts = tsSeconds(m);
      if (cfg.historyDays <= 0 || ts < cutoff) {
        skip(ts > 0 ? "older_than_history_days" : "no_timestamp");
        continue;
      }
      // Baileys 7: номер собеседника чата по lid — в remoteJidAlt (как у живых сообщений)
      if (m.key?.remoteJidAlt && m.key.remoteJid?.endsWith("@lid")) this.learnLid(m.key.remoteJid, m.key.remoteJidAlt);
      const r = mapMessage(m, this.mapOpts(true));
      if (r.kind !== "message") {
        skip(r.kind === "unresolved_lid" ? "unresolved_lid" : r.reason);
        continue;
      }
      if (r.message.media) this.store.put(m); // файл скачается по запросу CRM
      // после сбоя: недавнее — как обычные новые сообщения (заявки, «ждёт ответа»); повторы CRM отсечёт
      if (cfg.historyLiveSince !== null && ts >= cfg.historyLiveSince) {
        out.push({ ...r.message, history: undefined, catchup: true });
        continue;
      }
      out.push(r.message);
    }
    out.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
    for (let i = 0; i < out.length; i += 100) this.outbox.push({ messages: out.slice(i, i + 100) });
    this.history.messages += out.length;
    this.history.batches += 1;
    if (h.isLatest) this.history.done = true;
    log.info("history_batch", {
      received: h.messages.length,
      kept: out.length,
      skipped,
      mappings: h.lidPnMappings?.length ?? 0,
      latest: h.isLatest === true,
      progress: h.progress ?? null,
    });
  }

  private onMessages(messages: WAMessage[], kind: "live" | "append"): void {
    const out: BridgeMessage[] = [];
    for (const m of messages) {
      if (!m.key?.id) continue;
      this.lastEventAt = new Date();
      this.store.put(m);
      if (kind === "live" && !m.key.fromMe) {
        // прочитано (не заглушка CIPHERTEXT); неудачи считает журнал библиотеки — noteDecryptFailure
        if (m.message && m.messageStubType !== WAMessageStubType.CIPHERTEXT) this.decryptOk.push(Date.now());
        if (this.decryptOk.length > 5000) this.decryptOk.splice(0, this.decryptOk.length - 5000);
      }
      if (m.key.remoteJidAlt && m.key.remoteJid?.endsWith("@lid")) this.learnLid(m.key.remoteJid, m.key.remoteJidAlt);
      const r = mapMessage(m, this.mapOpts(false));
      if (r.kind === "message") out.push(kind === "append" ? { ...r.message, catchup: true } : r.message);
      else if (r.kind === "unresolved_lid") this.deferLid(r.lid, m);
      else if (r.reason !== "empty" && !r.reason.startsWith("stub_")) log.info("message_skipped", { reason: r.reason, kind });
    }
    if (out.length) this.outbox.push({ messages: out });
  }

  private onStatuses(updates: { key: { id?: string | null; fromMe?: boolean | null }; update: { status?: number | null } }[]): void {
    const statuses: BridgeStatus[] = [];
    const at = new Date().toISOString();
    for (const u of updates) {
      const s = mapStatus(u.key, u.update.status);
      if (s) statuses.push({ ...s, at });
    }
    if (statuses.length) {
      this.lastEventAt = new Date();
      this.outbox.push({ statuses });
    }
  }

  private onCalls(calls: { id: string; from: string; status: string; date: Date; isGroup?: boolean }[]): void {
    const out: BridgeMessage[] = [];
    for (const c of calls) {
      const m = mapMissedCall(c, (lid) => this.store.resolveLid(lid), callUuid);
      if (m) out.push(m);
    }
    if (out.length) this.outbox.push({ messages: out });
  }

  private onContacts(contacts: Partial<Contact>[]): void {
    for (const c of contacts) {
      const lid = c.lid ?? (c.id?.endsWith("@lid") ? c.id : null);
      const pn = c.phoneNumber ?? (c.id && !c.id.endsWith("@lid") ? c.id : null);
      if (lid && pn) this.learnLid(lid, pn);
    }
  }

  private learnLid(lidJid: string, pnJid: string): void {
    const lid = lidUser(lidJid);
    const phone = phoneFromJid(pnJid);
    if (!lid || !phone) return;
    if (!this.store.setLid(lid, phone)) return;
    const waiting = this.pendingLid.get(lid);
    if (waiting?.length) {
      this.pendingLid.delete(lid);
      this.onMessages(waiting, "live");
    }
  }

  private deferLid(lid: string, m: WAMessage): void {
    // Baileys 7 хранит соответствия lid → номер сам (в ключах сессии): спросим его
    const sock = this.sock;
    void sock?.signalRepository.lidMapping
      .getPNForLID(`${lid}@lid`)
      .then((pn) => {
        if (pn) this.learnLid(`${lid}@lid`, asJid(pn, "s.whatsapp.net") ?? pn);
      })
      .catch(() => undefined);
    const list = this.pendingLid.get(lid) ?? [];
    list.push(m);
    this.pendingLid.set(lid, list.slice(-50));
    let total = 0;
    for (const l of this.pendingLid.values()) total += l.length;
    if (total > PENDING_LID_MAX) {
      const first = this.pendingLid.keys().next().value;
      if (first) this.pendingLid.delete(first);
    }
    log.warn("lid_unresolved", { pending: total });
  }

  // ── отправка ──

  private async onWhatsApp(jid: string): Promise<boolean> {
    const hit = this.onWhatsAppCache.get(jid);
    if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.exists;
    if (!this.sock) return true;
    try {
      const res = await Promise.race([this.sock.onWhatsApp(jid), new Promise<undefined>((r) => setTimeout(() => r(undefined), 8000))]);
      const exists = res?.[0]?.exists;
      if (typeof exists !== "boolean") return true; // не узнали — не мешаем отправке
      this.onWhatsAppCache.set(jid, { exists, at: Date.now() });
      return exists;
    } catch {
      return true;
    }
  }

  private async fetchFile(url: string): Promise<Buffer> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new BridgeError("file_rejected", "Неверный адрес файла");
    }
    if (!cfg.fileOrigins.includes(u.origin)) throw new BridgeError("file_rejected", "Файл не из хранилища CRM");
    let res: Response;
    try {
      res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      throw new BridgeError("file_rejected", `Не удалось получить файл: ${errorFields(err).message ?? ""}`);
    }
    if (!res.ok) throw new BridgeError("file_rejected", `Хранилище ответило ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > cfg.maxFileBytes) throw new BridgeError("file_rejected", "Файл пустой или слишком большой");
    return buf;
  }

  async send(req: SendRequest): Promise<{ external_id: string }> {
    const sock = this.sock;
    if (!sock || this.state !== "open") throw new BridgeError("not_connected", "WhatsApp не подключён к CRM");
    if (!/^[1-9][0-9]{5,19}$/.test(req.chat_id)) throw new BridgeError("bad_request", "Неверный номер");
    const jid = `${req.chat_id}@s.whatsapp.net`;

    let content: AnyMessageContent;
    if (req.type === "text") {
      const text = (req.text ?? "").trim();
      if (!text) throw new BridgeError("bad_request", "Пустое сообщение");
      content = { text };
    } else {
      if (!req.media?.url) throw new BridgeError("bad_request", "Нет файла");
      const bytes = await this.fetchFile(req.media.url);
      const mime = req.media.mime;
      const caption = (req.text ?? "").trim() || undefined;
      switch (req.type) {
        case "image":
          content = { image: bytes, ...(caption ? { caption } : {}) };
          break;
        case "video":
          content = { video: bytes, ...(caption ? { caption } : {}) };
          break;
        case "audio":
          content = { audio: bytes, ptt: mime === "audio/ogg", mimetype: mime === "audio/ogg" ? "audio/ogg; codecs=opus" : mime };
          break;
        default:
          content = { document: bytes, mimetype: mime, fileName: req.media.filename ?? "file" };
      }
    }
    if (!(await this.onWhatsApp(jid))) throw new BridgeError("bad_contact", "Этого номера нет в WhatsApp");

    const quoted = req.quoted_id ? this.store.getByUuid(req.quoted_id) : undefined;
    let sent: WAMessage | undefined;
    try {
      sent = await sock.sendMessage(jid, content, quoted ? { quoted } : undefined);
    } catch (err) {
      log.warn("send_failed", errorFields(err));
      throw new BridgeError("send_failed", "WhatsApp не принял сообщение");
    }
    if (!sent?.key?.id) throw new BridgeError("send_failed", "WhatsApp не вернул id сообщения");
    this.store.markSent(sent.key.id);
    this.store.put(sent);
    this.lastEventAt = new Date();
    return { external_id: msgUuid(sent.key.id) };
  }

  // ── управление ──

  async logout(): Promise<void> {
    const sock = this.sock;
    this.lastChannelState = null;
    if (sock) {
      try {
        await sock.logout();
      } catch (err) {
        log.warn("logout_failed", errorFields(err));
      }
    }
    rmSync(this.authDir, { recursive: true, force: true });
    this.state = "logged_out";
    this.qrPng = null;
    this.pushChannel("qr");
    this.sock = null;
    try {
      sock?.end(undefined);
    } catch {
      // уже закрыт
    }
    this.scheduleRestart(1000);
  }

  reconnect(): void {
    const sock = this.sock;
    this.sock = null;
    try {
      sock?.end(undefined);
    } catch {
      // уже закрыт
    }
    this.state = "connecting";
    this.scheduleRestart(500);
  }

  stop(): void {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    try {
      this.sock?.end(undefined);
    } catch {
      // уже закрыт
    }
  }

  /** Библиотека сообщила, что входящее не расшифровалось (её журнал — единственное надёжное место, см. index.ts). */
  noteDecryptFailure(): void {
    this.decryptFailed.push(Date.now());
    if (this.decryptFailed.length > 5000) this.decryptFailed.splice(0, this.decryptFailed.length - 5000);
  }

  /** Сколько входящих за последний час не расшифровалось и сколько прочитано: мост «подключён», но может не читать сообщения. */
  private decryptStats() {
    const hourAgo = Date.now() - 3600_000;
    this.decryptFailed = this.decryptFailed.filter((t) => t > hourAgo);
    this.decryptOk = this.decryptOk.filter((t) => t > hourAgo);
    return { failed_1h: this.decryptFailed.length, ok_1h: this.decryptOk.length };
  }

  status() {
    return {
      state: this.state,
      qr: this.state === "qr" ? this.qrPng : null,
      qr_at: this.qrAt?.toISOString() ?? null,
      me: this.me,
      connected_at: this.connectedAt?.toISOString() ?? null,
      last_event_at: this.lastEventAt?.toISOString() ?? null,
      last_disconnect: this.lastDisconnect ? { code: this.lastDisconnect.code, at: this.lastDisconnect.at.toISOString() } : null,
      history: this.history,
      store: this.store.size,
      pending_lid: this.pendingLid.size,
      decrypt: this.decryptStats(),
    };
  }
}

function tsSeconds(m: WAMessage): number {
  const t = m.messageTimestamp as number | { low: number; high: number; toNumber?: () => number } | null | undefined;
  if (typeof t === "number") return t;
  if (t && typeof t === "object") return typeof t.toNumber === "function" ? t.toNumber() : t.high * 4294967296 + (t.low >>> 0);
  return 0;
}
