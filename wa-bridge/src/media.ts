import { downloadMediaMessage, type WAMessage, type WASocket } from "@whiskeysockets/baileys";
import type { Logger } from "pino";
import { errorFields, log } from "./log.ts";
import { baseMime, contentType, mediaOf, unwrap, vcardOf } from "./map.ts";
import type { Store } from "./store.ts";

// Файлы из сообщений: CRM забирает их по запросу (адрес с подписью), мост в этот момент скачивает файл
// у WhatsApp и расшифровывает. Если у WhatsApp файл уже протух — просит телефон выложить его заново.
// Недавно отданное держим в памяти несколько минут: CRM может повторить запрос.

export type MediaFile = { bytes: Buffer; mime: string; filename: string };

const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX = 12;

export class Media {
  private readonly cache = new Map<string, { file: MediaFile; at: number }>();

  private readonly store: Store;
  private readonly getSock: () => WASocket | null;
  private readonly logger: Logger;
  private readonly maxBytes: number;

  constructor(store: Store, getSock: () => WASocket | null, logger: Logger, maxBytes: number) {
    this.store = store;
    this.getSock = getSock;
    this.logger = logger;
    this.maxBytes = maxBytes;
  }

  async get(uuid: string): Promise<MediaFile | { error: "not_found" | "too_large" | "unavailable" }> {
    const hit = this.cache.get(uuid);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.file;
    const msg = this.store.getByUuid(uuid);
    if (!msg) return { error: "not_found" };
    const inner = unwrap(msg.message);
    const type = contentType(inner);
    if (!inner || !type) return { error: "not_found" };

    const vcard = vcardOf(inner);
    if (vcard) return this.keep(uuid, { bytes: Buffer.from(vcard.vcard, "utf8"), mime: "text/vcard", filename: "contact.vcf" });

    const meta = mediaOf(type, inner);
    if (!meta) return { error: "not_found" };
    if (meta.size && meta.size > this.maxBytes) return { error: "too_large" };

    const sock = this.getSock();
    try {
      const bytes = await downloadMediaMessage(msg as WAMessage, "buffer", {}, {
        logger: this.logger,
        reuploadRequest: async (m) => {
          if (!sock) throw new Error("socket_closed");
          return sock.updateMediaMessage(m);
        },
      });
      if (bytes.byteLength > this.maxBytes) return { error: "too_large" };
      return this.keep(uuid, { bytes, mime: baseMime(meta.mime) ?? "application/octet-stream", filename: meta.filename ?? "file" });
    } catch (err) {
      log.warn("media_download_failed", { type, ...errorFields(err) });
      return { error: "unavailable" };
    }
  }

  private keep(uuid: string, file: MediaFile): MediaFile {
    this.cache.set(uuid, { file, at: Date.now() });
    if (this.cache.size > CACHE_MAX) {
      const oldest = [...this.cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) this.cache.delete(oldest[0]);
    }
    return file;
  }
}
